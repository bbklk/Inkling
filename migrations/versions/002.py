"""Persist the original UTC day of the fictional creator catalog."""

from alembic import op

from inkling.schema1 import community_catalog

revision = "002"
down_revision = "001"


def upgrade():
    # The initial revision uses create_all on a clean installation.
    community_catalog.create(op.get_bind(), checkfirst=True)


def downgrade():
    community_catalog.drop(op.get_bind(), checkfirst=True)
