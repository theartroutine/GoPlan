from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('ai', '0005_alter_aiinteraction_error_code'),
    ]

    operations = [
        migrations.AddField(
            model_name='aiinteraction',
            name='used_recent_chat',
            field=models.BooleanField(editable=False, null=True),
        ),
    ]
