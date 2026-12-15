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
    SettlementUnderfundedError,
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
    reopen_settlement,
    set_contribution,
    update_expense,
)
from trips.services import NotTripMemberError, TripNotFoundError, TripPermissionError, TripTerminalError

EXPENSE_PERMISSIONS = [permissions.IsAuthenticated, IsProfileCompleted]


def _service_error_response(exc, *, status_code: int, error_code: str | None = None):
    return Response(
        {"detail": str(exc), "error_code": error_code or exc.error_code},
        status=status_code,
    )


def _permission_error_response(exc):
    return _service_error_response(
        exc,
        status_code=status.HTTP_403_FORBIDDEN,
        error_code="NOT_CAPTAIN",
    )


def _trip_not_visible_response():
    return Response(
        {"detail": "Trip not found.", "error_code": TripNotFoundError.error_code},
        status=status.HTTP_404_NOT_FOUND,
    )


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


class ExpenseListCreateAPIView(ReadWriteThrottleScopeMixin, APIView):
    permission_classes = EXPENSE_PERMISSIONS
    read_throttle_scope = "expenses_list"
    write_throttle_scope = "expenses_create"

    def get(self, request, trip_id):
        query = ExpenseDashboardQuerySerializer(data=request.query_params)
        query.is_valid(raise_exception=True)
        filter_name = query.validated_data["filter"]
        search = query.validated_data["q"].strip()
        try:
            trip, membership = get_expense_dashboard_access(trip_id=trip_id, actor=request.user)
        except TripNotFoundError as exc:
            return _service_error_response(exc, status_code=status.HTTP_404_NOT_FOUND)
        except NotTripMemberError:
            return _trip_not_visible_response()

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

        try:
            expense = create_expense(
                trip_id=trip_id,
                actor=request.user,
                **data,
            )
        except TripNotFoundError as exc:
            return _service_error_response(exc, status_code=status.HTTP_404_NOT_FOUND)
        except NotTripMemberError:
            return _trip_not_visible_response()
        except TripPermissionError as exc:
            return _permission_error_response(exc)
        except TripTerminalError as exc:
            return _service_error_response(exc, status_code=status.HTTP_409_CONFLICT)
        except (SettlementAlreadyFinalizedError, ParticipantConflictError) as exc:
            return _service_error_response(exc, status_code=status.HTTP_409_CONFLICT)
        except ExpenseServiceError as exc:
            return _service_error_response(exc, status_code=status.HTTP_400_BAD_REQUEST)

        return Response(ExpenseResponseSerializer(expense).data, status=status.HTTP_201_CREATED)


class ExpenseReportAPIView(APIView):
    permission_classes = EXPENSE_PERMISSIONS
    throttle_scope = "expense_report"

    def get(self, request, trip_id):
        try:
            report = build_expense_report(trip_id=trip_id, actor=request.user)
        except TripNotFoundError:
            return _trip_not_visible_response()
        return Response(
            serialize_report_response(report, request_user=request.user),
            headers={"Cache-Control": "private, no-store"},
        )


class ExpenseDetailAPIView(ReadWriteThrottleScopeMixin, APIView):
    permission_classes = EXPENSE_PERMISSIONS
    read_throttle_scope = "expenses_detail"
    write_throttle_scope = "expenses_change"

    def get(self, request, trip_id, expense_id):
        try:
            detail = build_expense_detail(
                trip_id=trip_id,
                expense_id=expense_id,
                actor=request.user,
            )
        except (TripNotFoundError, ExpenseNotFoundError) as exc:
            return _service_error_response(exc, status_code=status.HTTP_404_NOT_FOUND)
        except NotTripMemberError:
            return _trip_not_visible_response()

        return Response(serialize_expense_detail_response(detail))

    def patch(self, request, trip_id, expense_id):
        serializer = UpdateExpenseSerializer(data=request.data, context={"request": request})
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        try:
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
        except (TripNotFoundError, ExpenseNotFoundError) as exc:
            return _service_error_response(exc, status_code=status.HTTP_404_NOT_FOUND)
        except NotTripMemberError:
            return _trip_not_visible_response()
        except TripPermissionError as exc:
            return _permission_error_response(exc)
        except (ExpenseLockedError, TripTerminalError, CollectorNotParticipantError, ParticipantConflictError) as exc:
            return _service_error_response(exc, status_code=status.HTTP_409_CONFLICT)
        except ExpenseServiceError as exc:
            return _service_error_response(exc, status_code=status.HTTP_400_BAD_REQUEST)

        return Response(serialize_expense_detail_response(detail))

    def delete(self, request, trip_id, expense_id):
        # DELETE carries the version in the query string because bodies are not portable.
        serializer = DeleteExpenseSerializer(data=request.query_params)
        serializer.is_valid(raise_exception=True)

        try:
            delete_expense(
                trip_id=trip_id,
                expense_id=expense_id,
                actor=request.user,
                **serializer.validated_data,
            )
        except (TripNotFoundError, ExpenseNotFoundError) as exc:
            return _service_error_response(exc, status_code=status.HTTP_404_NOT_FOUND)
        except NotTripMemberError:
            return _trip_not_visible_response()
        except TripPermissionError as exc:
            return _permission_error_response(exc)
        except (ExpenseLockedError, TripTerminalError, ParticipantConflictError) as exc:
            return _service_error_response(exc, status_code=status.HTTP_409_CONFLICT)
        except ExpenseServiceError as exc:
            return _service_error_response(exc, status_code=status.HTTP_400_BAD_REQUEST)

        return Response(status=status.HTTP_204_NO_CONTENT)


class ExpenseContributionAPIView(APIView):
    permission_classes = EXPENSE_PERMISSIONS
    throttle_scope = "expenses_contributions"

    def patch(self, request, trip_id, expense_id, user_id):
        serializer = SetContributionSerializer(data=request.data, context={"request": request})
        serializer.is_valid(raise_exception=True)

        try:
            contribution = set_contribution(
                trip_id=trip_id,
                expense_id=expense_id,
                target_user_id=user_id,
                actor=request.user,
                **serializer.validated_data,
            )
        except (ExpenseNotFoundError, TripNotFoundError) as exc:
            return _service_error_response(exc, status_code=status.HTTP_404_NOT_FOUND)
        except NotTripMemberError:
            return _trip_not_visible_response()
        except TripPermissionError as exc:
            return _permission_error_response(exc)
        except (ExpenseLockedError, TripTerminalError, ParticipantConflictError) as exc:
            return _service_error_response(exc, status_code=status.HTTP_409_CONFLICT)
        except ContributionUserNotParticipantError as exc:
            return _service_error_response(exc, status_code=status.HTTP_409_CONFLICT)
        except ExpenseServiceError as exc:
            return _service_error_response(exc, status_code=status.HTTP_400_BAD_REQUEST)

        return Response(ContributionResponseSerializer(contribution).data)


class SettlementFinalizeAPIView(APIView):
    permission_classes = EXPENSE_PERMISSIONS
    throttle_scope = "settlement_finalize"

    def post(self, request, trip_id):
        serializer = FinalizeSettlementSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            settlement = finalize_settlement(trip_id=trip_id, actor=request.user, **serializer.validated_data)
        except TripNotFoundError as exc:
            return _service_error_response(exc, status_code=status.HTTP_404_NOT_FOUND)
        except NotTripMemberError:
            return _trip_not_visible_response()
        except TripPermissionError as exc:
            return _permission_error_response(exc)
        except TripTerminalError as exc:
            return _service_error_response(exc, status_code=status.HTTP_409_CONFLICT)
        except SettlementAlreadyFinalizedError as exc:
            return _service_error_response(exc, status_code=status.HTTP_409_CONFLICT)
        except SettlementUnderfundedError as exc:
            return _service_error_response(exc, status_code=status.HTTP_409_CONFLICT)
        except ExpenseServiceError as exc:
            return _service_error_response(exc, status_code=status.HTTP_409_CONFLICT)

        return Response(TripSettlementSerializer(settlement).data)


class SettlementReopenAPIView(APIView):
    permission_classes = EXPENSE_PERMISSIONS
    throttle_scope = "settlement_reopen"

    def post(self, request, trip_id):
        try:
            settlement = reopen_settlement(trip_id=trip_id, actor=request.user)
        except TripNotFoundError as exc:
            return _service_error_response(exc, status_code=status.HTTP_404_NOT_FOUND)
        except NotTripMemberError:
            return _trip_not_visible_response()
        except TripPermissionError as exc:
            return _permission_error_response(exc)
        except TripTerminalError as exc:
            return _service_error_response(exc, status_code=status.HTTP_409_CONFLICT)
        except (SettlementNotFinalizedError, SettlementTransferActivityError) as exc:
            return _service_error_response(exc, status_code=status.HTTP_409_CONFLICT)

        return Response(TripSettlementSerializer(settlement).data)


class MyPaymentsPagination(LimitOffsetPagination):
    default_limit = 10
    max_limit = 20


class MyPaymentsAPIView(APIView):
    permission_classes = EXPENSE_PERMISSIONS
    throttle_scope = "my_payments"

    def get(self, request):
        paginator = MyPaymentsPagination()
        page = paginator.paginate_queryset(list_my_payments(actor=request.user), request)
        return paginator.get_paginated_response(MyPaymentSerializer(page, many=True).data)


class SettlementTransferSentAPIView(APIView):
    permission_classes = EXPENSE_PERMISSIONS
    throttle_scope = "settlement_transfer_action"

    def post(self, request, trip_id, transfer_id):
        try:
            transfer = mark_transfer_sent(
                trip_id=trip_id,
                transfer_id=transfer_id,
                actor=request.user,
            )
        except (TripNotFoundError, TransferNotFoundError) as exc:
            return _service_error_response(exc, status_code=status.HTTP_404_NOT_FOUND)
        except NotTripMemberError:
            return _trip_not_visible_response()
        except NotTransferPayerError as exc:
            return _service_error_response(exc, status_code=status.HTTP_403_FORBIDDEN)
        except ExpenseServiceError as exc:
            return _service_error_response(exc, status_code=status.HTTP_409_CONFLICT)

        return Response(SettlementTransferSerializer(transfer).data)


class SettlementTransferReceivedAPIView(APIView):
    permission_classes = EXPENSE_PERMISSIONS
    throttle_scope = "settlement_transfer_action"

    def post(self, request, trip_id, transfer_id):
        try:
            transfer = confirm_transfer_received(
                trip_id=trip_id,
                transfer_id=transfer_id,
                actor=request.user,
            )
        except (TripNotFoundError, TransferNotFoundError) as exc:
            return _service_error_response(exc, status_code=status.HTTP_404_NOT_FOUND)
        except NotTripMemberError:
            return _trip_not_visible_response()
        except NotTransferRecipientError as exc:
            return _service_error_response(exc, status_code=status.HTTP_403_FORBIDDEN)
        except ExpenseServiceError as exc:
            return _service_error_response(exc, status_code=status.HTTP_409_CONFLICT)

        return Response(SettlementTransferSerializer(transfer).data)
