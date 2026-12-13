"""Operational metrics only. Receipt recognition never runs on the server."""
import logging

from rest_framework import serializers
from rest_framework.parsers import JSONParser
from rest_framework.response import Response

from expenses.proposal_views import ProposalView
from expenses.services import _get_member_trip

logger = logging.getLogger("goplan.receipts")


class ScanMetricSerializer(serializers.Serializer):
    outcome = serializers.ChoiceField(choices=["read", "uncertain", "failed", "cancelled", "timeout"])
    latency_ms = serializers.IntegerField(min_value=0, max_value=60000)
    retry = serializers.BooleanField()

    def validate(self, attrs):
        if self.initial_data.keys() != self.fields.keys():
            raise serializers.ValidationError("Unexpected scan fields.")
        return attrs


class ReceiptScanView(ProposalView):
    throttle_scope = "receipt_scans"
    parser_classes = [JSONParser]

    def post(self, request, trip_id):
        _get_member_trip(trip_id, request.user)
        serializer = ScanMetricSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        metric = dict(serializer.validated_data, engine="local", provider_calls=0, cost_usd="0")
        logger.info("receipt_scan", extra={"scan": metric})
        return Response({})
