from decimal import Decimal

from rest_framework import serializers

from expenses.models import EXPENSE_TITLE_MAX_LENGTH, ExpenseProposal
from expenses.serializers import ParticipantSelectionSerializer, format_decimal, serialize_user


class ProposalInputSerializer(serializers.Serializer):
    def validate(self, attrs):
        if self.initial_data.keys() - self.fields.keys():
            raise serializers.ValidationError("Unexpected proposal fields.")
        return attrs


class SubmitProposalSerializer(ProposalInputSerializer, ParticipantSelectionSerializer):
    request_id = serializers.UUIDField()
    participant_membership_ids = serializers.ListField(child=serializers.UUIDField(), allow_empty=False, required=False)
    title = serializers.CharField(max_length=EXPENSE_TITLE_MAX_LENGTH)
    description = serializers.CharField(required=False, allow_blank=True, default="", max_length=2000)
    total_amount = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0.01"))
    currency_code = serializers.CharField(min_length=3, max_length=3)
    participant_ids = serializers.ListField(child=serializers.UUIDField(), allow_empty=False)


class DecideProposalSerializer(ProposalInputSerializer):
    decision = serializers.ChoiceField(choices=[ExpenseProposal.Status.APPROVED, ExpenseProposal.Status.REJECTED])


class ProposalSerializer(serializers.ModelSerializer):
    class Meta:
        model = ExpenseProposal
        fields = [
            "id", "title", "description", "currency_code", "split_mode", "participants", "status",
            "created_at", "decided_at", "expense_id",
        ]

    def to_representation(self, instance):
        return {
            **super().to_representation(instance),
            "participants": [
                {key: value for key, value in row.items() if key != "membership_id"}
                for row in instance.participants
            ],
            "total_amount": format_decimal(instance.total_amount, instance.currency_code),
            "proposer": serialize_user(instance.proposer),
            "decided_by": serialize_user(instance.decided_by) if instance.decided_by_id else None,
        }
