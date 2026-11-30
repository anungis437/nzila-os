"""State only. Source-owned platform0107 validates/installs provider identity."""
from django.db import migrations, models

class Migration(migrations.Migration):
    dependencies = [('notifications', '0002_converge_models_to_physical_schema')]
    operations = [migrations.SeparateDatabaseAndState(state_operations=[
        migrations.AddConstraint(model_name='notificationdeliverylog', constraint=models.UniqueConstraint(
            fields=['external_event_id', 'event'], condition=models.Q(external_event_id__isnull=False),
            name='notification_delivery_log_provider_event_uidx')),
    ])]
