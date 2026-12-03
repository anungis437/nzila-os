"""Record the existing platform0023 acknowledgment constraint without replaying its DDL."""
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("content", "0008_ingestion_source_constraints")]

    operations = [
        migrations.SeparateDatabaseAndState(
            database_operations=[],
            state_operations=[
                migrations.AddConstraint(
                    model_name="signaturedocuments",
                    constraint=models.CheckConstraint(
                        condition=models.expressions.RawSQL(
                            '"provider_acknowledged_at" IS NULL OR ("provider_envelope_id" IS NOT NULL AND "provider"::text <> \'internal\')',
                            (), output_field=models.BooleanField(),
                        ),
                        name="signature_documents_provider_ack_ck",
                    ),
                ),
            ],
        ),
    ]
