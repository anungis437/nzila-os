"""State only. Platform0107 owns preserving physical integrity; no SQL replay."""
from django.db import migrations, models

class Migration(migrations.Migration):
    dependencies = [('unions', '0006_gate0_residual_model_state')]
    operations = [migrations.SeparateDatabaseAndState(state_operations=[
        migrations.AddConstraint(model_name='employers', constraint=models.UniqueConstraint(
            fields=['organization_id', 'id'], name='employers_org_id_uq')),
        migrations.AddConstraint(model_name='employers', constraint=models.CheckConstraint(
            name='employers_parent_not_self_ck', condition=models.expressions.RawSQL(
                'parent_company_id IS NULL OR parent_company_id <> id', (), output_field=models.BooleanField()))),
    ])]
