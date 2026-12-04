"""Return the database-assigned identity of one directory model.

The runtime guard owns organization_members.id. This changes ORM receipt
handling, never UUID/default storage geometry, membership or case authority.
"""
from django.db import DatabaseError, NotSupportedError, connections, models, transaction


class ServerReturningDirectoryUUIDField(models.UUIDField):
    db_returning = True

    def get_internal_type(self):
        return "UUIDField"

    def deconstruct(self):
        name, _path, args, kwargs = super().deconstruct()
        return name, "django.db.models.UUIDField", args, kwargs


def directory_primary_key(inherited):
    """Preserve the actual inherited default, options and physical column order."""
    if not isinstance(inherited, models.UUIDField) or not inherited.primary_key:
        raise TypeError("Directory identity requires the reviewed UUID primary key")
    _name, _path, args, kwargs = inherited.deconstruct()
    field = ServerReturningDirectoryUUIDField(*args, **kwargs)
    field.creation_counter = inherited.creation_counter
    return field


class DirectoryIdentityQuerySet(models.QuerySet):
    def bulk_create(
        self, objs, batch_size=None, ignore_conflicts=False,
        update_conflicts=False, update_fields=None, unique_fields=None,
    ):
        # Django5.2's supplied-PK branch deliberately discards a returned PK.
        # Keep its batched INSERT/compiler and no-signal semantics, but bind
        # EVERY returned identity, including objects that supplied a UUID.
        if self.model._meta.db_table != "organization_members":
            raise TypeError("Directory returning manager is model-specific")
        if batch_size is not None and batch_size <= 0:
            raise ValueError("Batch size must be a positive integer.")
        if ignore_conflicts:
            raise NotSupportedError(
                "Directory ignore_conflicts cannot provide exact per-object identities"
            )
        opts = self.model._meta
        for parent in opts.all_parents:
            if parent._meta.concrete_model is not opts.concrete_model:
                raise ValueError("Can't bulk create a multi-table inherited model")
        objs = list(objs)
        if not objs:
            return objs
        if len({id(obj) for obj in objs}) != len(objs):
            raise ValueError("Each directory bulk input must be a distinct object")
        if any(obj._meta.concrete_model is not opts.concrete_model for obj in objs):
            raise TypeError("Directory bulk input has a different concrete model")
        if unique_fields:
            unique_fields = [opts.get_field(opts.pk.name if name == "pk" else name)
                             for name in unique_fields]
        if update_fields:
            update_fields = [opts.get_field(name) for name in update_fields]
        on_conflict = self._check_bulk_create_options(
            False, update_conflicts, update_fields, unique_fields,
        )
        self._for_write = True
        using = self.db
        if not connections[using].features.can_return_rows_from_bulk_insert:
            raise NotSupportedError("Directory bulk creation requires complete RETURNING")
        returning = opts.db_returning_fields
        if opts.pk not in returning:
            raise DatabaseError("Directory primary key RETURNING is not configured")
        fields = [field for field in opts.concrete_fields if not field.generated]
        self._prepare_for_bulk_create(objs)
        with transaction.atomic(using=using, savepoint=False):
            rows = self._batched_insert(
                objs, fields, batch_size, on_conflict=on_conflict,
                update_fields=update_fields, unique_fields=unique_fields,
            )
            if len(rows) != len(objs) or any(len(row) != len(returning) for row in rows):
                raise DatabaseError("Directory bulk RETURNING receipt is incomplete")
            pk_index = returning.index(opts.pk)
            returned_ids = [row[pk_index] for row in rows]
            if any(value is None for value in returned_ids):
                raise DatabaseError("Directory bulk RETURNING identity is absent")
            # Independently bind the receipt to the immutable org/user tuple.
            # A partial/read-withheld/incorrectly ordered response rolls back.
            actual = {
                str(pk): (str(org), user)
                for pk, org, user in self.model._base_manager.using(using)
                .filter(pk__in=returned_ids)
                .values_list("pk", "organization_id", "user_id")
            }
            for obj, pk in zip(objs, returned_ids):
                if actual.get(str(pk)) != (str(obj.organization_id), obj.user_id):
                    raise DatabaseError("Directory bulk returned identity tuple differs")
            for obj, row in zip(objs, rows):
                for value, field in zip(row, returning):
                    setattr(obj, field.attname, value)
                obj._state.adding = False
                obj._state.db = using
        return objs


class DirectoryIdentityManager(models.Manager.from_queryset(DirectoryIdentityQuerySet)):
    pass
