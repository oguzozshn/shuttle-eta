"""Send messages through an existing Telegram bot.

Only sendMessage is used. This app never polls for updates or sets a webhook, so it can
share a bot token with another program without taking that program's incoming messages.
"""

from datetime import datetime
from zoneinfo import ZoneInfo

import httpx

from .estimator import Estimate


class TelegramError(RuntimeError):
    """The message could not be delivered."""


def format_message(
    estimate: Estimate, scheduled: datetime, previous: datetime | None, timezone: str
) -> str:
    def hhmm(value: datetime) -> str:
        return value.astimezone(ZoneInfo(timezone)).strftime("%H:%M")

    lines = [
        f"🚐 Shuttle at your stop around {hhmm(estimate.best_guess)}",
        f"Range: {hhmm(estimate.optimistic)} to {hhmm(estimate.pessimistic)}",
        f"Official pickup time: {hhmm(scheduled)}",
    ]
    if previous:
        lines.append(f"Previous estimate: {hhmm(previous)}")
    return "\n".join(lines)


def send_message(token: str, chat_id: str, text: str) -> None:
    # Errors deliberately leave out the URL, because it contains the bot token.
    try:
        response = httpx.post(
            f"https://api.telegram.org/bot{token}/sendMessage",
            json={"chat_id": chat_id, "text": text},
            timeout=15,
        )
    except httpx.HTTPError as exc:
        raise TelegramError(f"Telegram request failed: {type(exc).__name__}") from None
    if response.is_error:
        raise TelegramError(f"Telegram returned HTTP {response.status_code}")
