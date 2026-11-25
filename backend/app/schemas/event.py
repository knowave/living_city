from pydantic import BaseModel, ConfigDict


class WorldEventRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    sequence: int
    tick: int
    type: str
    payload: dict
    schema_version: int
