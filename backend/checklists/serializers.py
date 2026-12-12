from rest_framework import serializers


class TaskInput(serializers.Serializer):
    def to_internal_value(self, data):
        if isinstance(data, dict) and data.keys() - self.fields.keys():
            raise serializers.ValidationError({"detail": "Unexpected task fields."})
        return super().to_internal_value(data)


class CreateTask(TaskInput):
    request_id = serializers.UUIDField()
    title = serializers.CharField(max_length=200)
    assignee_id = serializers.UUIDField(allow_null=True, default=None)


class DeleteTask(TaskInput):
    version = serializers.IntegerField(min_value=1)


class UpdateTask(DeleteTask):
    title = serializers.CharField(max_length=200, required=False)
    assignee_id = serializers.UUIDField(allow_null=True, required=False)
    done = serializers.BooleanField(required=False)

    def validate_done(self, value):
        # BooleanField also accepts strings and integers by default.
        if not isinstance(self.initial_data.get("done"), bool):
            raise serializers.ValidationError("Expected true or false.")
        return value

    def validate(self, attrs):
        changes = attrs.keys() - {"version"}
        if not changes or ("done" in changes and len(changes) > 1):
            raise serializers.ValidationError("Edit task details or completion separately.")
        return attrs
