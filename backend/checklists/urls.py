from django.urls import path

from .views import ChecklistView, TaskView

app_name = "checklists"
urlpatterns = [
    path("<uuid:trip_id>/checklist", ChecklistView.as_view(), name="list"),
    path("<uuid:trip_id>/checklist/<uuid:task_id>", TaskView.as_view(), name="task"),
]
