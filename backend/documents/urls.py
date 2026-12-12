from django.urls import path

from documents import views

app_name = "documents"
urlpatterns = [
    path("<uuid:trip_id>/documents", views.Documents.as_view(), name="list"),
    path("<uuid:trip_id>/documents/<uuid:document_id>", views.Detail.as_view(), name="detail"),
    path("<uuid:trip_id>/documents/<uuid:document_id>/original", views.Original.as_view(), name="original"),
]
