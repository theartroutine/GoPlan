from __future__ import annotations

from django.utils.http import parse_etags
from rest_framework import permissions, status
from rest_framework.exceptions import NotFound
from rest_framework.pagination import CursorPagination, LimitOffsetPagination
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.permissions import IsProfileCompleted
from accounts.throttling import ReadWriteThrottleScopeMixin
from expenses.serializers import (
    ContributionResponseSerializer,
    CreateExpenseSerializer,
    DeleteExpenseSerializer,
    ExpenseDashboardQuerySerializer,
    FinalizeSettlementSerializer,
    ExpenseResponseSerializer,
    MyPaymentSerializer,
    SetContributionSerializer,
    SettlementTransferSerializer,
    TripSettlementSerializer,
    UpdateExpenseSerializer,
    serialize_dashboard_page_response,
    serialize_expense_detail_response,
    serialize_report_response,
)
from expenses.services import (
    EXPENSE_LIST_ORDERING,
    CollectorNotParticipantError,
    ContributionUserNotParticipantError,
    ExpenseLockedError,
    ExpenseNotFoundError,
    ExpenseServiceError,
    NotTransferPayerError,
    NotTransferRecipientError,
    ParticipantConflictError,
    SettlementAlreadyFinalizedError,
    SettlementNotFinalizedError,
    SettlementTransferActivityError,
    TransferNotFoundError,
    build_expense_detail,
    build_expense_report,
    confirm_transfer_received,
    create_expense,
    delete_expense,
    expense_dashboard_etag,
    expense_dashboard_summary,
    expense_rows,
    finalize_settlement,
    get_expense_dashboard_access,
    list_dashboard_expenses,
    list_my_payments,
    mark_transfer_sent,
    my_payment_page,
    reopen_settlement,
    set_contribution,
    update_expense,
)
from shared.service_errors import ServiceErrorMixin, respond
from trips.services import NotTripMemberError, TripNotFoundError, TripPermissionError, TripTerminalError

EXPENSE_PERMISSIONS = [permissions.IsAuthenticated, IsProfileCompleted]


def _trip_not_visible_response():
    return Response(
        {"detail": "Trip not found.", "error_code": TripNotFoundError.error_code},
        status=status.HTTP_404_NOT_FOUND,
    )


def _hide_trip(exc):
    # The generic body does not reveal whether the trip exists.
    return _trip_not_visible_response()


NOT_FOUND = respond(status.HTTP_404_NOT_FOUND)
FORBIDDEN = respond(status.HTTP_403_FORBIDDEN)
NOT_CAPTAIN = respond(status.HTTP_403_FORBIDDEN, error_code="NOT_CAPTAIN")
CONFLICT = respond(status.HTTP_409_CONFLICT)
BAD_REQUEST = respond(status.HTTP_400_BAD_REQUEST)

TRIP_ACCESS_ERRORS = (
    (TripNotFoundError, NOT_FOUND),
    (NotTripMemberError, _hide_trip),
)
EXPENSE_ACCESS_ERRORS = (
    ((TripNotFoundError, ExpenseNotFoundError), NOT_FOUND),
    (NotTripMemberError, _hide_trip),
)
# Creating an expense reports a missing collector as 400; editing reports it as 409.
CREATE_EXPENSE_ERRORS = (
    *TRIP_ACCESS_ERRORS,
    (TripPermissionError, NOT_CAPTAIN),
    ((TripTerminalError, SettlementAlreadyFinalizedError, ParticipantConflictError), CONFLICT),
    (ExpenseServiceError, BAD_REQUEST),
)
UPDATE_EXPENSE_ERRORS = (
    *EXPENSE_ACCESS_ERRORS,
    (TripPermissionError, NOT_CAPTAIN),
    ((ExpenseLockedError, TripTerminalError, CollectorNotParticipantError, ParticipantConflictError), CONFLICT),
    (ExpenseServiceError, BAD_REQUEST),
)
DELETE_EXPENSE_ERRORS = (
    *EXPENSE_ACCESS_ERRORS,
    (TripPermissionError, NOT_CAPTAIN),
    ((ExpenseLockedError, TripTerminalError, ParticipantConflictError), CONFLICT),
    (ExpenseServiceError, BAD_REQUEST),
)


class ExpenseAPIView(ServiceErrorMixin, APIView):
    permission_classes = EXPENSE_PERMISSIONS


class ExpenseListPagination(CursorPagination):
    page_size = 50
    max_page_size = 100
    page_size_query_param = "limit"
    cursor_query_param = "cursor"
    ordering = EXPENSE_LIST_ORDERING


# The dashboard holds private amounts. Clients keep it in memory and revalidate with the ETag.
DASHBOARD_CACHE_CONTROL = "private, no-store"


def _etag_matches(request, etag: str) -> bool:
    tags = parse_etags(request.headers.get("If-None-Match", ""))
    return "*" in tags or etag in {tag.removeprefix("W/") for tag in tags}


class ExpenseListCreateAPIView(ReadWriteThrottleScopeMixin, ExpenseAPIView):
    read_throttle_scope = "expenses_list"
    write_throttle_scope = "expenses_create"

    def get_service_errors(self):
        return CREATE_EXPENSE_ERRORS if self.request.method == "POST" else TRIP_ACCESS_ERRORS

    def get(self, request, trip_id):
        query = ExpenseDashboardQuerySerializer(data=request.query_params)
        query.is_valid(raise_exception=True)
        filter_name = query.validated_data["filter"]
        search = query.validated_data["q"].strip()
        trip, membership = get_expense_dashboard_access(trip_id=trip_id, actor=request.user)

        variant = (
            filter_name,
            search,
            request.query_params.get("cursor", ""),
            request.query_params.get("limit", ""),
        )
        etag = expense_dashboard_etag(trip, membership, variant=variant)
        headers = {"ETag": etag, "Cache-Control": DASHBOARD_CACHE_CONTROL}
        if _etag_matches(request, etag):
            return Response(status=status.HTTP_304_NOT_MODIFIED, headers=headers)

        paginator = ExpenseListPagination()
        try:
            page = paginator.paginate_queryset(
                list_dashboard_expenses(trip, filter=filter_name, query=search), request, view=self,
            )
        except NotFound:
            return Response(
                {"detail": "Invalid cursor.", "error_code": "INVALID_CURSOR"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        dashboard = {**expense_dashboard_summary(trip, membership), "expenses": expense_rows(page)}
        return Response(
            serialize_dashboard_page_response(
                dashboard, request_user=request.user, next_link=paginator.get_next_link(),
            ),
            headers=headers,
        )

    def post(self, request, trip_id):
        serializer = CreateExpenseSerializer(data=request.data, context={"request": request})
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        expense = create_expense(
            trip_id=trip_id,
            actor=request.user,
            **data,
        )
        return Response(ExpenseResponseSerializer(expense).data, status=status.HTTP_201_CREATED)


class ExpenseReportAPIView(ExpenseAPIView):
    throttle_scope = "expense_report"
    service_errors = ((TripNotFoundError, _hide_trip),)

    def get(self, request, trip_id):
        report = build_expense_report(trip_id=trip_id, actor=request.user)
        return Response(
            serialize_report_response(report, request_user=request.user),
            headers={"Cache-Control": "private, no-store"},
        )


class ExpenseDetailAPIView(ReadWriteThrottleScopeMixin, ExpenseAPIView):
    read_throttle_scope = "expenses_detail"
    write_throttle_scope = "expenses_change"

    def get_service_errors(self):
        if self.request.method == "PATCH":
            return UPDATE_EXPENSE_ERRORS
        if self.request.method == "DELETE":
            return DELETE_EXPENSE_ERRORS
        return EXPENSE_ACCESS_ERRORS

    def get(self, request, trip_id, expense_id):
        detail = build_expense_detail(
            trip_id=trip_id,
            expense_id=expense_id,
            actor=request.user,
        )
        return Response(serialize_expense_detail_response(detail))

    def patch(self, request, trip_id, expense_id):
        serializer = UpdateExpenseSerializer(data=request.data, context={"request": request})
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        update_expense(
            trip_id=trip_id,
            expense_id=expense_id,
            actor=request.user,
            **data,
            update_collector="collector_id" in data,
        )
        detail = build_expense_detail(
            trip_id=trip_id,
            expense_id=expense_id,
            actor=request.user,
        )
        return Response(serialize_expense_detail_response(detail))

    def delete(self, request, trip_id, expense_id):
        # DELETE carries the version in the query string because bodies are not portable.
        serializer = DeleteExpenseSerializer(data=request.query_params)
        serializer.is_valid(raise_exception=True)

        delete_expense(
            trip_id=trip_id,
            expense_id=expense_id,
            actor=request.user,
            **serializer.validated_data,
        )
        return Response(status=status.HTTP_204_NO_CONTENT)


class ExpenseContributionAPIView(ExpenseAPIView):
    throttle_scope = "expenses_contributions"
    service_errors = (
        *EXPENSE_ACCESS_ERRORS,
        (TripPermissionError, NOT_CAPTAIN),
        (
            (ExpenseLockedError, TripTerminalError, ParticipantConflictError, ContributionUserNotParticipantError),
            CONFLICT,
        ),
        (ExpenseServiceError, BAD_REQUEST),
    )

    def patch(self, request, trip_id, expense_id, user_id):
        serializer = SetContributionSerializer(data=request.data, context={"request": request})
        serializer.is_valid(raise_exception=True)

        contribution = set_contribution(
            trip_id=trip_id,
            expense_id=expense_id,
            target_user_id=user_id,
            actor=request.user,
            **serializer.validated_data,
        )
        return Response(ContributionResponseSerializer(contribution).data)


class SettlementFinalizeAPIView(ExpenseAPIView):
    throttle_scope = "settlement_finalize"
    service_errors = (
        *TRIP_ACCESS_ERRORS,
        (TripPermissionError, NOT_CAPTAIN),
        # Every expense error, including an already finalized or underfunded settlement.
        ((TripTerminalError, ExpenseServiceError), CONFLICT),
    )

    def post(self, request, trip_id):
        serializer = FinalizeSettlementSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        settlement = finalize_settlement(trip_id=trip_id, actor=request.user, **serializer.validated_data)
        return Response(TripSettlementSerializer(settlement).data)


class SettlementReopenAPIView(ExpenseAPIView):
    throttle_scope = "settlement_reopen"
    service_errors = (
        *TRIP_ACCESS_ERRORS,
        (TripPermissionError, NOT_CAPTAIN),
        ((TripTerminalError, SettlementNotFinalizedError, SettlementTransferActivityError), CONFLICT),
    )

    def post(self, request, trip_id):
        settlement = reopen_settlement(trip_id=trip_id, actor=request.user)
        return Response(TripSettlementSerializer(settlement).data)


class MyPaymentsPagination(LimitOffsetPagination):
    default_limit = 10
    max_limit = 20

    def paginate_queryset(self, queryset, request, view=None):
        self.request = request
        self.limit = self.get_limit(request)
        self.offset = self.get_offset(request)
        self.count = self.get_count(queryset)
        if self.count > self.limit and self.template is not None:
            self.display_page_controls = True
        if self.count == 0 or self.offset > self.count:
            return []
        return list(my_payment_page(queryset, count=self.count, offset=self.offset, limit=self.limit))


class MyPaymentsAPIView(APIView):
    permission_classes = EXPENSE_PERMISSIONS
    throttle_scope = "my_payments"

    def get(self, request):
        paginator = MyPaymentsPagination()
        page = paginator.paginate_queryset(list_my_payments(actor=request.user), request)
        return paginator.get_paginated_response(MyPaymentSerializer(page, many=True).data)


class SettlementTransferSentAPIView(ExpenseAPIView):
    throttle_scope = "settlement_transfer_action"
    service_errors = (
        ((TripNotFoundError, TransferNotFoundError), NOT_FOUND),
        (NotTripMemberError, _hide_trip),
        (NotTransferPayerError, FORBIDDEN),
        (ExpenseServiceError, CONFLICT),
    )

    def post(self, request, trip_id, transfer_id):
        transfer = mark_transfer_sent(
            trip_id=trip_id,
            transfer_id=transfer_id,
            actor=request.user,
        )
        return Response(SettlementTransferSerializer(transfer).data)


class SettlementTransferReceivedAPIView(ExpenseAPIView):
    throttle_scope = "settlement_transfer_action"
    service_errors = (
        ((TripNotFoundError, TransferNotFoundError), NOT_FOUND),
        (NotTripMemberError, _hide_trip),
        (NotTransferRecipientError, FORBIDDEN),
        (ExpenseServiceError, CONFLICT),
    )

    def post(self, request, trip_id, transfer_id):
        transfer = confirm_transfer_received(
            trip_id=trip_id,
            transfer_id=transfer_id,
            actor=request.user,
        )
        return Response(SettlementTransferSerializer(transfer).data)
