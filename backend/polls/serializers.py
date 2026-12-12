from rest_framework import serializers


class PollText(serializers.CharField):
    def to_internal_value(self, data):
        if not isinstance(data, str):
            self.fail("invalid")
        return super().to_internal_value(data)


class PollInputSerializer(serializers.Serializer):
    def validate(self, attrs):
        if self.initial_data.keys() - self.fields.keys():
            raise serializers.ValidationError("Unexpected poll fields.")
        return attrs


class CreatePollSerializer(PollInputSerializer):
    request_id = serializers.UUIDField()
    question = PollText(max_length=200)
    choices = serializers.ListField(child=PollText(max_length=100), min_length=2, max_length=10)

    def validate_choices(self, choices):
        if len({" ".join(label.split()).casefold() for label in choices}) != len(choices):
            raise serializers.ValidationError("Enter distinct choices.")
        return choices


class VoteSerializer(PollInputSerializer):
    choice_id = serializers.UUIDField()
