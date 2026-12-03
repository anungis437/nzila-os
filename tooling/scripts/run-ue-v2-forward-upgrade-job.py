"""Run and remove one owned staging job. No database URL/password is printed."""
import json
import hashlib
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

SUBSCRIPTION = "d562ba7f-d891-4504-a489-10917c0ebaaf"
GROUP = "nzila-canada-staging-rg"
ENVIRONMENT = "nzila-ue-v2-staging-env"
IDENTITY = f"/subscriptions/{SUBSCRIPTION}/resourceGroups/{GROUP}/providers/Microsoft.ManagedIdentity/userAssignedIdentities/nzila-ue-v2-staging-id"
APPLICATION_SOURCE = "6a60c95c9de17e9343e0414bb51766afbc190054"
STAGING_LOG_WORKSPACE = "ce2ff61f-0059-46eb-b18b-a9be8162d009"
ADMIN_SECRET_NAME = "operator-password"
APP_NAME = "nzila-ue-v2-staging-app"
TARGET_REVISION = APP_NAME + "--rel" + APPLICATION_SOURCE[:10]
APPROVED_PREDECESSOR_SOURCE = "6a60c95c9de17e9343e0414bb51766afbc190054"
APPROVED_PREDECESSOR_IMAGE = "nzilaventuresacr.azurecr.io/nzila-os-union-eyes-v2@sha256:2bf18216fda45d71395b6396ec65b3974745f5446696d378f6ea6d37fe2e67ef"
PRIOR_REVISION = APP_NAME + "--rel" + APPROVED_PREDECESSOR_SOURCE[:10]
APPLICATION_IMAGE = "nzilaventuresacr.azurecr.io/nzila-os-union-eyes-v2@sha256:2bf18216fda45d71395b6396ec65b3974745f5446696d378f6ea6d37fe2e67ef"
STAGING_DOMAIN = "whitemoss-055b7430.canadacentral.azurecontainerapps.io"
VERIFIED_OPERATOR_BINDING = None


class AzureFailure(RuntimeError):
    pass


def azure(*args, timeout=75):
    try:
        result = subprocess.run(
            ["az", *args, "--subscription", SUBSCRIPTION, "--only-show-errors"],
            capture_output=True, text=True, timeout=timeout, check=False,
        )
    except subprocess.TimeoutExpired:
        raise AzureFailure(f"Azure {args[0]} operation timed out") from None
    if result.returncode:
        # Never serialize argv: job creation carries the protected environment
        # secret. Provider errors are retained only as a bounded error code.
        code = re.search(r"\(([A-Za-z][A-Za-z0-9]+)\)", result.stderr)
        raise AzureFailure(f"Azure {args[0]} operation failed: {code.group(1) if code else 'COMMAND_FAILED'}")
    return result.stdout.strip()


def extract_receipts(raw):
    receipts = []
    try:
        document = json.loads(raw)
        if isinstance(document, list):
            raw = "\n".join(json.dumps(row) for row in document)
    except ValueError:
        pass
    for line in raw.splitlines():
        try:
            decoded = json.loads(line)
            if isinstance(decoded, dict):
                line = str(decoded.get("Log", decoded.get("Log_s", line)))
        except ValueError:
            pass
        if "UE_UPGRADE_RECEIPT " not in line:
            continue
        try:
            value, _ = json.JSONDecoder().raw_decode(line.split("UE_UPGRADE_RECEIPT ", 1)[1])
            if isinstance(value, dict):
                receipts.append(value)
        except ValueError:
            continue
    return receipts


def candidate_revision():
    properties = json.loads(azure("containerapp", "revision", "show", "-g", GROUP, "-n", APP_NAME,
                                  "--revision", TARGET_REVISION, "--query", "properties", "-o", "json"))
    assert properties.get("active") is True, "QUALIFIED_EXISTING_REVISION_NOT_ACTIVE"
    images = [c.get("image") for c in properties.get("template", {}).get("containers", [])]
    assert APPLICATION_IMAGE in images, "EXISTING_REVISION_IMAGE_PROVENANCE_REFUSED"
    return properties


def http_json(host, path):
    assert host in [APP_NAME + "." + STAGING_DOMAIN, TARGET_REVISION + "." + STAGING_DOMAIN]
    assert path in ["/api/version", "/api/health"]
    with urllib.request.urlopen("https://" + host + path, timeout=10) as response:
        return json.load(response)


def prepare_apply_cutover():
    # Qualify the exact still-serving predecessor and already prepared candidate.
    # After commit, preserve the database and recover forward to this candidate.
    candidate_revision()
    traffic = json.loads(azure("containerapp", "show", "-g", GROUP, "-n", APP_NAME,
                               "--query", "properties.configuration.ingress.traffic", "-o", "json"))
    assert any(t.get("revisionName") == PRIOR_REVISION and t.get("weight") == 100 for t in traffic), "PRIOR_TRAFFIC_CHANGED_BEFORE_UPGRADE"
    assert http_json(APP_NAME + "." + STAGING_DOMAIN, "/api/version").get("gitSha") == APPROVED_PREDECESSOR_SOURCE, "PRIOR_LIVE_SOURCE_CHANGED"
    prior = json.loads(azure("containerapp", "revision", "show", "-g", GROUP, "-n", APP_NAME, "--revision", PRIOR_REVISION, "--query", "properties.template.containers[].image", "-o", "json"))
    assert APPROVED_PREDECESSOR_IMAGE in prior, "PRIOR_LIVE_IMAGE_CHANGED"


def settle_existing_revision(attempts=60):
    initial = candidate_revision()
    if initial.get("runningState") == "ActivationFailed":
        azure("containerapp", "revision", "restart", "-g", GROUP, "-n", APP_NAME,
              "--revision", TARGET_REVISION, "-o", "none")
    deadline = time.monotonic() + 300
    for _ in range(attempts):
        properties = candidate_revision()
        if properties.get("healthState") == "Healthy" and properties.get("runningState") == "Running":
            try:
                version = http_json(TARGET_REVISION + "." + STAGING_DOMAIN, "/api/version")
                assert version.get("gitSha") == APPLICATION_SOURCE, "READY_REVISION_SOURCE_PROVENANCE_REFUSED"
                health = http_json(TARGET_REVISION + "." + STAGING_DOMAIN, "/api/health")
                if health.get("status") == "healthy":
                    break
            except (urllib.error.URLError, TimeoutError, ValueError):
                pass
        if time.monotonic() >= deadline:
            raise AzureFailure("UPGRADE_COMMITTED_FORWARD_RECOVERY_REQUIRED_REVISION_NOT_READY")
        time.sleep(5)
    else:
        raise AzureFailure("UPGRADE_COMMITTED_FORWARD_RECOVERY_REQUIRED_REVISION_NOT_READY")
    azure("containerapp", "ingress", "traffic", "set", "-g", GROUP, "-n", APP_NAME,
          "--revision-weight", TARGET_REVISION + "=100", "-o", "none")
    for _ in range(12):
        try:
            version = http_json(APP_NAME + "." + STAGING_DOMAIN, "/api/version")
            health = http_json(APP_NAME + "." + STAGING_DOMAIN, "/api/health")
            if version.get("gitSha") == APPLICATION_SOURCE and health.get("status") == "healthy":
                return {"revision": TARGET_REVISION, "applicationSourceSha": APPLICATION_SOURCE,
                        "applicationImage": APPLICATION_IMAGE, "trafficPercent": 100,
                        "liveVersionAndHealthVerified": True, "priorRevisionRetained": True,
                        "baseReleaseAcceptance": "NOT_PROVEN_BY_ROLLOUT"}
        except (urllib.error.URLError, TimeoutError, ValueError):
            pass
        time.sleep(5)
    raise AzureFailure("UPGRADE_COMMITTED_FORWARD_RECOVERY_REQUIRED_PUBLIC_SOURCE_NOT_VERIFIED")


def job_spec(image, password, source, operation, run_id, name):
    """Native secretRef fields keep secret values out of command-line arguments."""
    values = {
        "UE_ENVIRONMENT": "staging",
        "PGHOST": "nzila-ue-v2-staging-db-d562ba7f.postgres.database.azure.com",
        "PGDATABASE": "ue_v2_staging", "PGUSER": "uev2admin",
        "UE_UPGRADE_OPERATOR_SOURCE_SHA": source, "UE_UPGRADE_OPERATION": operation,
        "UE_UPGRADE_RUN_ID": run_id, "UE_UPGRADE_JOB_NAME": name,
        "UE_UPGRADE_CONFIRM": f"UPGRADE ue_v2_staging PRESERVING ROWS FOR {APPLICATION_SOURCE}",
        "UE_UPGRADE_EXPECTED_PLAN_DIGEST": os.environ.get("EXPECTED_PLAN", ""),
        "UE_UPGRADE_EXPECTED_BEFORE_DIGEST": os.environ.get("EXPECTED_BEFORE", ""),
    }
    return {
        "location": "canadacentral",
        "identity": {"type": "UserAssigned", "userAssignedIdentities": {IDENTITY: {}}},
        "tags": {"change": "CHG-2026-0114", "scope": "staging-forward-upgrade", "runId": run_id, "source": source},
        "properties": {
            "environmentId": f"/subscriptions/{SUBSCRIPTION}/resourceGroups/{GROUP}/providers/Microsoft.App/managedEnvironments/{ENVIRONMENT}",
            "workloadProfileName": "Consumption",
            "configuration": {
                "triggerType": "Manual", "replicaTimeout": 1200, "replicaRetryLimit": 0,
                "manualTriggerConfig": {"parallelism": 1, "replicaCompletionCount": 1},
                "registries": [{"server": "nzilaventuresacr.azurecr.io", "identity": IDENTITY}],
                "secrets": [
                    {"name": ADMIN_SECRET_NAME, "value": password},
                    {"name": "runtime-url", "keyVaultUrl": "https://nzila-ue-v2-staging-kv.vault.azure.net/secrets/database-url", "identity": IDENTITY},
                ],
            },
            "template": {"containers": [{
                "name": "forward-operator", "image": image, "resources": {"cpu": 1, "memory": "2Gi"},
                "env": [{"name": key, "value": value} for key, value in values.items()] + [
                    {"name": "PGPASSWORD", "secretRef": ADMIN_SECRET_NAME},
                    {"name": "UE_UPGRADE_READ_DATABASE_URL", "secretRef": "runtime-url"},
                ],
            }]},
        },
    }


def validate_rehearsal(run, receipt, control, source, rehearsal_id, plan, before):
    assert str(run.get("id")) == rehearsal_id, "REHEARSAL_RUN_ID_REFUSED"
    assert run.get("path") == ".github/workflows/ue-v2-staging-forward-upgrade.yml", "REHEARSAL_WORKFLOW_REFUSED"
    assert run.get("head_branch") == "main" and run.get("head_sha") == source, "REHEARSAL_SOURCE_REFUSED"
    assert run.get("event") == "workflow_dispatch" and run.get("status") == "completed" and run.get("conclusion") == "success", "REHEARSAL_RUN_NOT_SUCCESSFUL"
    assert run.get("repository", {}).get("full_name") == "anungis437/nzila-os", "REHEARSAL_REPOSITORY_REFUSED"
    for record in [receipt, control]:
        assert record.get("operatorSourceSha") == source and record.get("applicationSourceSha") == APPLICATION_SOURCE, "REHEARSAL_ARTIFACT_SOURCE_REFUSED"
        assert record.get("operation") == "rehearse", "REHEARSAL_OPERATION_REFUSED"
    assert receipt.get("executionRunId") == rehearsal_id and control.get("runId") == rehearsal_id, "REHEARSAL_ID_REFUSED"
    assert receipt.get("status") == "PASS_STAGING_TRANSACTIONAL_REHEARSAL", "REHEARSAL_RECEIPT_NOT_SUCCESSFUL"
    assert receipt.get("changesCommitted") is False and receipt.get("fullRollbackVerified") is True, "REHEARSAL_ROLLBACK_NOT_PROVEN"
    assert receipt.get("temporaryPrivilegesRemoved") is True and receipt.get("productionDeployment") is False
    assert control.get("status") == "PASS" and control.get("executionStatus") == "Succeeded" and control.get("ownedJobAndSecretRemoved") is True, "REHEARSAL_CLEANUP_NOT_PROVEN"
    assert receipt.get("planDigest") == plan and receipt.get("beforeDigest") == before, "REHEARSAL_DIGEST_BINDING_REFUSED"
    if VERIFIED_OPERATOR_BINDING is not None:
        for value in [receipt,control]:
            assert value.get("sourceAdmissionSha256") == VERIFIED_OPERATOR_BINDING["sourceAdmissionSha256"], "REHEARSAL_ADMISSION_BINDING_REFUSED"
            assert value.get("changeRecordSha256") == VERIFIED_OPERATOR_BINDING["changeRecordSha256"], "REHEARSAL_CHANGE_RECORD_BINDING_REFUSED"
            assert value.get("operatorBindingSha256") == os.environ.get("OPERATOR_BINDING_SHA256"), "REHEARSAL_OPERATOR_PACKAGE_BINDING_REFUSED"


def require_rehearsal(source):
    rehearsal_id = os.environ.get("REHEARSAL_RUN_ID", "")
    assert re.fullmatch(r"[0-9]+", rehearsal_id), "SUCCESSFUL_REHEARSAL_RUN_ID_REQUIRED"
    for key in ["EXPECTED_PLAN", "EXPECTED_BEFORE"]:
        assert re.fullmatch(r"[a-f0-9]{64}", os.environ.get(key, "")), "REHEARSAL_DIGEST_REQUIRED"
    def gh(*args):
        try:
            result = subprocess.run(["gh", *args], capture_output=True, text=True, timeout=60)
        except subprocess.TimeoutExpired:
            raise AzureFailure("Rehearsal evidence retrieval timed out") from None
        if result.returncode:
            raise AzureFailure("Rehearsal GitHub evidence retrieval failed")
        return result.stdout
    try:
        run = json.loads(gh("api", f"repos/anungis437/nzila-os/actions/runs/{rehearsal_id}"))
        with tempfile.TemporaryDirectory(prefix="ue-rehearsal-receipt-") as private:
            gh("run", "download", rehearsal_id, "--repo", "anungis437/nzila-os",
               "--name", f"ue-staging-forward-upgrade-rehearse-{rehearsal_id}", "--dir", private)
            receipt = json.loads((pathlib.Path(private) / "operation-receipt.json").read_text())
            control = json.loads((pathlib.Path(private) / "job-control.json").read_text())
            validate_rehearsal(run, receipt, control, source, rehearsal_id,
                               os.environ["EXPECTED_PLAN"], os.environ["EXPECTED_BEFORE"])
    except (ValueError, TypeError, AttributeError, OSError):
        raise AzureFailure("Rehearsal evidence is unreadable") from None
    return rehearsal_id


def configure_verified_operator_binding():
    """Only the digest-bound artifact of this protected workflow selects appC.
    The workflow independently re-runs the existing CHG/actual-CI gate before
    invoking this job; no dispatch input or raw environment SHA selects appC.
    """
    global APPLICATION_SOURCE, APPLICATION_IMAGE, TARGET_REVISION, VERIFIED_OPERATOR_BINDING
    temporary = os.environ.get("RUNNER_TEMP", "")
    assert temporary and pathlib.Path(temporary).is_absolute(), "OPERATOR_BOUND_TEMPORARY_ROOT_REQUIRED"
    root = pathlib.Path(temporary).resolve()
    file = pathlib.Path(os.environ.get("OPERATOR_BINDING_PATH", ""))
    expected = os.environ.get("OPERATOR_BINDING_SHA256", "")
    assert root.is_absolute() and file.is_absolute() and root in file.resolve().parents, "OPERATOR_BOUND_ARTIFACT_PATH_REQUIRED"
    assert file.name == "operator-build-binding.json" and file.is_file() and not file.is_symlink(), "OPERATOR_BOUND_ARTIFACT_FILE_REQUIRED"
    assert re.fullmatch(r"[a-f0-9]{64}", expected), "OPERATOR_BOUND_ARTIFACT_DIGEST_REQUIRED"
    raw = file.read_bytes()
    assert hashlib.sha256(raw).hexdigest() == expected, "OPERATOR_BOUND_ARTIFACT_CHANGED"
    binding = json.loads(raw)
    assert binding.get("schema") == "UE_STAGING_FORWARD_OPERATOR_BUILD_BINDING/1" and binding.get("qualificationOnly") is False and binding.get("changeId") == "CHG-2026-0114", "OPERATOR_BOUND_ARTIFACT_SCOPE_REFUSED"
    assert binding.get("operatorSourceSha") == os.environ.get("GITHUB_SHA"), "OPERATOR_BOUND_SOURCE_MISMATCH"
    for key in ["applicationSourceSha", "applicationTreeSha", "operatorTreeSha"]:
        assert re.fullmatch(r"[a-f0-9]{40}", str(binding.get(key, ""))), "OPERATOR_BOUND_COMMIT_REQUIRED"
    for key in ["sourcePlanFileSha256", "sourcePlanDigest", "sourceAdmissionSha256", "changeRecordSha256"]:
        assert re.fullmatch(r"[a-f0-9]{64}", str(binding.get(key, ""))), "OPERATOR_BOUND_SOURCE_DIGEST_REQUIRED"
    assert binding.get("predecessorApplicationSourceSha") == APPROVED_PREDECESSOR_SOURCE, "OPERATOR_REVIEWED_PREDECESSOR_REQUIRED"
    image = binding.get("applicationImageRef", "")
    assert re.fullmatch(r"nzilaventuresacr\.azurecr\.io/nzila-os-union-eyes-v2@sha256:[a-f0-9]{64}", image), "OPERATOR_BOUND_APPLICATION_IMAGE_REQUIRED"
    APPLICATION_SOURCE = binding["applicationSourceSha"]
    APPLICATION_IMAGE = image
    TARGET_REVISION = APP_NAME + "--rel" + APPLICATION_SOURCE[:10]
    VERIFIED_OPERATOR_BINDING = binding
    return binding

def main():
    assert os.environ.get("GITHUB_REF") == "refs/heads/main", "MAIN_ONLY"
    assert os.environ.get("GITHUB_REPOSITORY") == "anungis437/nzila-os", "REPOSITORY_REFUSED"
    binding = configure_verified_operator_binding()
    run_id = os.environ["GITHUB_RUN_ID"]
    source = os.environ["GITHUB_SHA"]
    operation = os.environ["OPERATION"]
    image = os.environ["OPERATOR_IMAGE"]
    password = os.environ["PG_ADMIN_PASSWORD"]
    assert run_id.isdigit() and re.fullmatch(r"[a-f0-9]{40}", source)
    assert operation in ("preflight", "rehearse", "apply")
    assert re.fullmatch(r"nzilaventuresacr\.azurecr\.io/nzila-os-union-eyes-v2@sha256:[a-f0-9]{64}", image)
    assert password, "PROTECTED_STAGING_SECRET_MISSING"
    rehearsal_id = require_rehearsal(source) if operation == "apply" else None
    assert azure("account", "show", "--query", "id", "-o", "tsv") == SUBSCRIPTION
    if operation == "apply":
        prepare_apply_cutover()
    name = f"ue-v2-forward-{run_id}"
    assert len(name) < 32
    out = pathlib.Path("artifacts/ue-v2-forward-upgrade")
    out.mkdir(parents=True, exist_ok=True)
    record = {"status": "FAIL", "runId": run_id, "operatorSourceSha": source, "applicationSourceSha": APPLICATION_SOURCE,
              "operation": operation, "image": image, "job": name, "productionDeployment": False,
              "sourceAdmissionSha256": binding["sourceAdmissionSha256"], "changeRecordSha256": binding["changeRecordSha256"], "operatorBindingSha256": os.environ["OPERATOR_BINDING_SHA256"]}
    if rehearsal_id:
        record["rehearsalRunId"] = rehearsal_id
    receipt = None
    try:
        # JSON is a YAML subset accepted by the existing Azure CLI. The private
        # file is removed even when creation fails; it is never an artifact.
        with tempfile.TemporaryDirectory(prefix="ue-forward-private-") as private:
            manifest = pathlib.Path(private) / "job.yaml"
            fd = os.open(manifest, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "w") as handle:
                json.dump(job_spec(image, password, source, operation, run_id, name), handle)
            azure("containerapp", "job", "create", "-g", GROUP, "-n", name,
                  "--yaml", str(manifest), "-o", "none", timeout=180)
        execution = azure("containerapp", "job", "start", "-g", GROUP, "-n", name, "--query", "name", "-o", "tsv")
        assert re.fullmatch(re.escape(name) + r"-[a-z0-9-]+", execution), "EXECUTION_ID_REFUSED"
        record["execution"] = execution
        deadline = time.monotonic() + 1250
        status = "Unknown"
        poll = 0
        while time.monotonic() < deadline:
            poll += 1
            status = azure("containerapp", "job", "execution", "show", "-g", GROUP, "-n", name,
                           "--job-execution-name", execution, "--query", "properties.status", "-o", "tsv")
            try:
                logs = azure("containerapp", "job", "logs", "show", "-g", GROUP, "-n", name,
                             "--execution", execution, "--container", "forward-operator", "--tail", "100", "--format", "json", timeout=25)
                for candidate in extract_receipts(logs):
                    if candidate.get("executionRunId") == run_id and candidate.get("operatorSourceSha") == source:
                        receipt = candidate
            except (AzureFailure, subprocess.TimeoutExpired):
                pass
            # Finished job pods can disappear before the log-stream endpoint
            # returns. Query only this owned execution's structured receipts;
            # never collect unrelated application logs or business payloads.
            if not receipt and (poll % 4 == 0 or status in ("Succeeded", "Failed", "Stopped")):
                try:
                    query = ("ContainerAppConsoleLogs_CL | where TimeGenerated > ago(2h) "
                             f"| where ContainerJobName_s == '{name}' and ContainerGroupName_s startswith '{execution}' "
                             "| where Log_s startswith 'UE_UPGRADE_RECEIPT ' | project Log_s")
                    logs = azure("monitor", "log-analytics", "query", "--workspace", STAGING_LOG_WORKSPACE,
                                 "--analytics-query", query, "-o", "json", timeout=30)
                    for candidate in extract_receipts(logs):
                        if candidate.get("executionRunId") == run_id and candidate.get("operatorSourceSha") == source:
                            receipt = candidate
                except (AzureFailure, subprocess.TimeoutExpired):
                    pass
            if status in ("Succeeded", "Failed", "Stopped") and receipt:
                break
            if status in ("Failed", "Stopped"):
                break
            time.sleep(8)
        record["executionStatus"] = status
        if receipt:
            (out / "operation-receipt.json").write_text(json.dumps(receipt, indent=2) + "\n")
        assert status == "Succeeded", "AZURE_JOB_DID_NOT_SUCCEED"
        assert receipt, "AUTHORITATIVE_OPERATION_RECEIPT_MISSING"
        expected = {"preflight": "PASS_STAGING_SOURCE_AND_ROLLED_BACK_METADATA_PREFLIGHT", "rehearse": "PASS_STAGING_TRANSACTIONAL_REHEARSAL", "apply": "PASS_STAGING_FORWARD_UPGRADE"}
        assert receipt.get("status") == expected[operation], "DATABASE_OPERATION_DID_NOT_QUALIFY"
        assert receipt.get("applicationSourceSha") == APPLICATION_SOURCE and receipt.get("operation") == operation
        for key in ["sourceAdmissionSha256","changeRecordSha256"]:
            assert receipt.get(key) == binding[key], "OPERATION_SOURCE_AUTHORITY_BINDING_REFUSED"
        assert receipt.get("operatorBindingSha256") == os.environ["OPERATOR_BINDING_SHA256"], "OPERATION_PACKAGE_BINDING_REFUSED"
        assert receipt.get("applicationImageRef") == APPLICATION_IMAGE, "OPERATION_APPLICATION_IMAGE_BINDING_REFUSED"
        record["databaseOperationQualified"] = True
        if operation == "apply":
            record["stagingCutover"] = settle_existing_revision()
        record["status"] = "PASS"
        print(json.dumps({"job": name, "execution": execution, "operation": operation, "status": receipt["status"],
                          "planDigest": receipt["planDigest"], "beforeDigest": receipt["beforeDigest"]}))
    except (AssertionError, AzureFailure) as error:
        record["failure"] = str(error)
        raise
    finally:
        try:
            tags = json.loads(azure("containerapp", "job", "show", "-g", GROUP, "-n", name, "--query", "tags", "-o", "json"))
            assert tags.get("runId") == run_id and tags.get("scope") == "staging-forward-upgrade", "JOB_CUSTODY_MISMATCH"
            azure("containerapp", "job", "delete", "-g", GROUP, "-n", name, "--yes", "-o", "none", timeout=120)
            record["ownedJobAndSecretRemoved"] = True
        except (AssertionError, AzureFailure, subprocess.TimeoutExpired, ValueError, TypeError, AttributeError):
            record["ownedJobAndSecretRemoved"] = False
            record["status"] = "FAIL_OWNED_JOB_CLEANUP_UNCONFIRMED"
        (out / "job-control.json").write_text(json.dumps(record, indent=2) + "\n")
        if record.get("ownedJobAndSecretRemoved") is not True:
            raise AzureFailure("Owned staging job and secret removal could not be confirmed")


if __name__ == "__main__":
    try:
        main()
    except (AssertionError, AzureFailure, subprocess.TimeoutExpired) as error:
        # TimeoutExpired's default message contains argv and could reveal secrets.
        print("Staging forward upgrade refused: " + ("AZURE_TIMEOUT" if isinstance(error, subprocess.TimeoutExpired) else str(error)), file=sys.stderr)
        sys.exit(1)
