from django.contrib import admin
from django.urls import path, include
from django.conf import settings

from configs import health
from media.views import PublicMediaFileAPIView

# -------- Root URL Patterns --------
urlpatterns = [
    path('health/live/', health.live, name='health-live'),
    path('health/ready/', health.ready, name='health-ready'),
    path('admin/', admin.site.urls),
    path('api/', include('api.urls')),
]

if settings.DEBUG:
    # Serve only public avatars and covers. Private trip media keeps its access-checked routes.
    urlpatterns.append(path(
        f"{settings.MEDIA_URL.strip('/')}/<path:file_path>",
        PublicMediaFileAPIView.as_view(),
        name='debug-public-media',
    ))
