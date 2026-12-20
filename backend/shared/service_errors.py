from __future__ import annotations

from rest_framework.response import Response


def error_response(exc, status_code: int, *, error_code: str | None = None) -> Response:
    """The ``{"detail", "error_code"}`` body that service errors return."""
    return Response(
        {"detail": str(exc), "error_code": error_code or exc.error_code},
        status=status_code,
    )


def respond(status_code: int, *, error_code: str | None = None):
    """A row handler that returns the service error's own message and code."""
    return lambda exc: error_response(exc, status_code, error_code=error_code)


class ServiceErrorMixin:
    """Map the service errors a view lists to responses, in order.

    ``service_errors`` holds ``(exception types, handler)`` rows. Each view lists
    only the errors it handles. Anything unlisted reaches DRF unchanged, so
    validation, auth and throttling keep their usual responses and unexpected
    errors still fail loudly. Views whose methods map errors differently
    override ``get_service_errors``.
    """

    service_errors: tuple = ()

    def get_service_errors(self):
        return self.service_errors

    def handle_exception(self, exc):
        for errors, handler in self.get_service_errors():
            if isinstance(exc, errors):
                return handler(exc)
        return super().handle_exception(exc)
