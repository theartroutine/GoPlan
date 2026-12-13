from django.core.files.uploadhandler import TemporaryFileUploadHandler
from django.http import StreamingHttpResponse
from django.utils.http import content_disposition_header
from rest_framework import permissions
from rest_framework.exceptions import ValidationError
from rest_framework.parsers import JSONParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.permissions import IsProfileCompleted
from documents import services
from documents.serializers import MAX_BODY_BYTES, SharingSerializer, TooLarge, UploadSerializer, VersionSerializer


class DocumentView(APIView):
    permission_classes = [permissions.IsAuthenticated, IsProfileCompleted]
    parser_classes = [JSONParser]

    def finalize_response(self, *args, **kwargs):
        response = super().finalize_response(*args, **kwargs)
        response["Cache-Control"] = "private, no-store"
        return response


class Documents(DocumentView):
    parser_classes = [MultiPartParser]

    @property
    def throttle_scope(self):
        return "trip_document_upload" if self.request.method == "POST" else "trip_documents"

    def get(self, request, trip_id):
        return Response(services.list_documents(trip_id, request.user))

    def post(self, request, trip_id):
        if int(request.META.get("CONTENT_LENGTH") or 0) > MAX_BODY_BYTES:
            raise TooLarge()
        services.active_membership(trip_id, request.user)
        request._request.upload_handlers = [TemporaryFileUploadHandler(request._request)]
        if list(request.FILES) != ["file"] or len(request.FILES.getlist("file")) != 1:
            raise ValidationError({"detail": "Choose one document."})
        serializer = UploadSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(services.upload(trip_id, request.user, **serializer.validated_data), status=201)


class Detail(DocumentView):
    throttle_scope = "trip_document_change"

    def patch(self, request, trip_id, document_id):
        data = SharingSerializer(data=request.data)
        data.is_valid(raise_exception=True)
        return Response(services.change(trip_id, request.user, document_id, **data.validated_data))

    def delete(self, request, trip_id, document_id):
        data = VersionSerializer(data=request.data)
        data.is_valid(raise_exception=True)
        services.change(trip_id, request.user, document_id, **data.validated_data)
        return Response(status=204)


class Original(DocumentView):
    throttle_scope = "trip_document_original"

    def get(self, request, trip_id, document_id):
        doc = services.get_visible_document(trip_id=trip_id, actor=request.user, document_id=document_id)
        response = StreamingHttpResponse(services.original_chunks(doc, request.user), content_type=doc.content_type)
        response["Content-Length"] = doc.size
        response["Content-Disposition"] = content_disposition_header(True, doc.name)
        response["Content-Security-Policy"] = "default-src 'none'; sandbox"
        response["X-Content-Type-Options"] = "nosniff"
        return response
