from alembic import context
from inkling.db import engine, metadata

with engine.begin() as conn:
    context.configure(connection=conn, target_metadata=metadata)
    context.run_migrations()
