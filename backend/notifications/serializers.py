import base64

from cryptography.hazmat.primitives.asymmetric import ec
from rest_framework import serializers

from notifications.push import DESTINATION
from notifications.services import build_notification_payload


class NotificationSerializer(serializers.BaseSerializer):
    """Read-only serializer that delegates to the shared payload builder."""

    def to_representation(self, instance):
        invitation_statuses = self.context.get("invitation_statuses", {})
        return build_notification_payload(
            instance,
            invitation_status=invitation_statuses.get(instance.id),
        )


class PushKeysSerializer(serializers.Serializer):
    auth = serializers.RegexField(r"\A[A-Za-z0-9_-]{22}\Z", trim_whitespace=False)
    p256dh = serializers.RegexField(r"\A[A-Za-z0-9_-]{87}\Z", trim_whitespace=False)

    def validate_p256dh(self, value):
        try:
            point = base64.urlsafe_b64decode(value + "=")
            ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), point)
        except ValueError:
            raise serializers.ValidationError("Invalid subscription key.") from None
        return value


class PushSubscriptionSerializer(serializers.Serializer):
    account_id = serializers.UUIDField()
    device_id = serializers.UUIDField(required=False)
    endpoint = serializers.CharField(max_length=2048, trim_whitespace=False)
    keys = PushKeysSerializer()

    def validate_endpoint(self, value):
        if not DESTINATION.fullmatch(value):
            raise serializers.ValidationError("Unsupported push service.")
        return value


class PushDeviceSerializer(serializers.Serializer):
    device_id = serializers.UUIDField()


class OpenPushSerializer(PushDeviceSerializer):
    notification_id = serializers.UUIDField()
