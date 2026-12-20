from __future__ import annotations

from contextlib import ExitStack, contextmanager
from unittest.mock import patch


@contextmanager
def record_row_locks(**managers):
    """Record the order of ``select_for_update`` calls on the given managers.

    Each keyword names a lock and maps it to a model manager. The real
    ``select_for_update`` still runs, so the code under test takes the same
    row locks it would without the recorder.
    """
    lock_order: list[str] = []

    def recorder(name, select_for_update):
        def record(*args, **kwargs):
            lock_order.append(name)
            return select_for_update(*args, **kwargs)

        return record

    with ExitStack() as stack:
        for name, manager in managers.items():
            stack.enter_context(
                patch.object(
                    manager,
                    "select_for_update",
                    side_effect=recorder(name, manager.select_for_update),
                )
            )
        yield lock_order
