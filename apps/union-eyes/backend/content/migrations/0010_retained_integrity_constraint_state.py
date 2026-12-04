"""Record the retained platform constraint; current model construction owns fresh DDL."""
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [('content', '0009_signature_acknowledgment_constraint_state')]
    operations = [
        migrations.SeparateDatabaseAndState(
            database_operations=[],
            state_operations=[
                migrations.AddConstraint(
                    model_name='documents',
                    constraint=models.CheckConstraint(
                        condition=models.expressions.RawSQL('"org_id" IS NULL OR "org_id" = "organization_id"', (), output_field=models.BooleanField()),
                        name='documents_org_id_mirrors_organization_id',
                    ),
                ),
            ],
        ),
    ]
