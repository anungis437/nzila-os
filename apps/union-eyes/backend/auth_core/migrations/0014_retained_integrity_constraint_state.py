"""Record the retained platform constraint; current model construction owns fresh DDL."""
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [('auth_core', '0013_member_history_integrity')]
    operations = [
        migrations.SeparateDatabaseAndState(
            database_operations=[],
            state_operations=[
                migrations.AddConstraint(
                    model_name='scimconfigurations',
                    constraint=models.CheckConstraint(
                        condition=models.expressions.RawSQL('"deprovision_action" IN (\'suspend\', \'delete\', \'archive\')', (), output_field=models.BooleanField()),
                        name='scim_configurations_deprovision_check',
                    ),
                ),
            ],
        ),
    ]
