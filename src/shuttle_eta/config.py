from pathlib import Path
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Read from environment variables or a local .env file. See .env.example."""

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    travel_provider: Literal["google", "stub"] = "google"
    google_maps_api_key: str = ""
    telegram_bot_token: str = ""
    telegram_chat_id: str = ""
    timezone: str = "Europe/Istanbul"
    dwell_seconds: int = 60
    notify_shift_minutes: float = 3
    database_path: Path = Path("data/shuttle.db")
