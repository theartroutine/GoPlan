from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.throttling import ReadWriteThrottleScopeMixin

from expenses.proposal_serializers import DecideProposalSerializer, ProposalSerializer, SubmitProposalSerializer
from expenses.proposals import ProposalConflict, ProposalNotFound, decide_proposal, list_proposals, submit_proposal
from expenses.services import ExpenseServiceError, SettlementAlreadyFinalizedError
from expenses.views import EXPENSE_PERMISSIONS, _service_error_response
from trips.services import TripNotFoundError, TripPermissionError, TripTerminalError


class ProposalView(APIView):
    permission_classes = EXPENSE_PERMISSIONS

    def handle_exception(self, exc):
        if isinstance(exc, (TripNotFoundError, ProposalNotFound)):
            return _service_error_response(exc, status_code=status.HTTP_404_NOT_FOUND)
        if isinstance(exc, TripPermissionError):
            return _service_error_response(exc, status_code=status.HTTP_403_FORBIDDEN)
        if isinstance(exc, (TripTerminalError, SettlementAlreadyFinalizedError, ProposalConflict)):
            return _service_error_response(exc, status_code=status.HTTP_409_CONFLICT)
        if isinstance(exc, ExpenseServiceError):
            return _service_error_response(exc, status_code=status.HTTP_400_BAD_REQUEST)
        return super().handle_exception(exc)


class ProposalListCreateView(ReadWriteThrottleScopeMixin, ProposalView):
    read_throttle_scope = "expense_proposals"
    write_throttle_scope = "expense_proposal_submit"

    def get(self, request, trip_id):
        proposals = list_proposals(trip_id=trip_id, actor=request.user)
        return Response(ProposalSerializer(proposals, many=True).data)

    def post(self, request, trip_id):
        serializer = SubmitProposalSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        proposal = submit_proposal(trip_id=trip_id, actor=request.user, **serializer.validated_data)
        return Response(ProposalSerializer(proposal).data, status=status.HTTP_201_CREATED)


class ProposalDecisionView(ProposalView):
    throttle_scope = "expense_proposal_decision"

    def post(self, request, trip_id, proposal_id):
        serializer = DecideProposalSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        proposal = decide_proposal(
            trip_id=trip_id, proposal_id=proposal_id, actor=request.user, **serializer.validated_data,
        )
        return Response(ProposalSerializer(proposal).data)
