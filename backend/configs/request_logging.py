import logging
from time import perf_counter

from asgiref.sync import iscoroutinefunction
from django.utils.decorators import sync_and_async_middleware

logger = logging.getLogger("goplan.http")
HTTP_METHODS = {"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"}


def log_response(request, response, start):
    match = request.resolver_match
    method = request.method
    logger.log(
        logging.ERROR if response.status_code >= 500 else logging.INFO,
        "http_request",
        extra={
            "method": method if method in HTTP_METHODS else "OTHER",
            "route": match.view_name if match else "unmatched",
            "status": response.status_code,
            "duration_ms": round((perf_counter() - start) * 1000, 2),
        },
    )
    return response


@sync_and_async_middleware
def request_logging(get_response):
    if iscoroutinefunction(get_response):
        async def middleware(request):
            start = perf_counter()
            return log_response(request, await get_response(request), start)
    else:
        def middleware(request):
            start = perf_counter()
            return log_response(request, get_response(request), start)

    return middleware
