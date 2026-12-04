import importlib.util
import contextlib
import io
import copy
import json
import hashlib
import pathlib
import subprocess
import tempfile
import unittest
from unittest.mock import patch

path = pathlib.Path(__file__).with_name("run-ue-v2-forward-upgrade-job.py")
spec = importlib.util.spec_from_file_location("ue_forward_runner", path)
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)


@contextlib.contextmanager
def bound_operator_artifact(directory):
    """Structural workflow-artifact fixture only. Azure and real admission/CI
    are not proved by this unit-test fixture or these synthetic digests."""
    file=pathlib.Path(directory)/"operator-build-binding.json"
    value={"schema":"UE_STAGING_FORWARD_OPERATOR_BUILD_BINDING/1","qualificationOnly":False,"changeId":"CHG-2026-0114",
           "operatorSourceSha":runner.os.environ.get("GITHUB_SHA","a"*40),"operatorTreeSha":"b"*40,
           "applicationSourceSha":runner.APPLICATION_SOURCE,"applicationTreeSha":"c"*40,
           "sourcePlanFileSha256":"d"*64,"sourcePlanDigest":"e"*64,"sourceAdmissionSha256":"f"*64,
           "changeRecordSha256":"1"*64,"applicationImageRef":runner.APPLICATION_IMAGE,
           "predecessorApplicationSourceSha":runner.APPROVED_PREDECESSOR_SOURCE}
    file.write_text(json.dumps(value));file.chmod(0o600)
    with patch.dict(runner.os.environ,{"RUNNER_TEMP":str(pathlib.Path(directory).resolve()),"OPERATOR_BINDING_PATH":str(file.resolve()),"OPERATOR_BINDING_SHA256":hashlib.sha256(file.read_bytes()).hexdigest()}):
        yield value,file


class ForwardJobControls(unittest.TestCase):
    def setUp(self):
        self.original_binding=(runner.APPLICATION_SOURCE,runner.APPLICATION_IMAGE,runner.TARGET_REVISION,runner.VERIFIED_OPERATOR_BINDING)
    def tearDown(self):
        runner.APPLICATION_SOURCE,runner.APPLICATION_IMAGE,runner.TARGET_REVISION,runner.VERIFIED_OPERATOR_BINDING=self.original_binding
    def test_apply_downloads_the_published_rehearsal_artifact_and_requires_its_receipts(self):
        source, plan, before, run_id = "a" * 40, "b" * 64, "c" * 64, "123"
        workflow = path.parents[2] / ".github/workflows/ue-v2-staging-forward-upgrade.yml"
        self.assertIn("name: ue-staging-forward-upgrade-${{ inputs.operation }}-${{ github.run_id }}", workflow.read_text())
        run = {"id": 123, "path": ".github/workflows/ue-v2-staging-forward-upgrade.yml", "head_branch": "main",
               "head_sha": source, "event": "workflow_dispatch", "status": "completed", "conclusion": "success",
               "repository": {"full_name": "anungis437/nzila-os"}}
        receipt = {"operatorSourceSha": source, "applicationSourceSha": runner.APPLICATION_SOURCE, "operation": "rehearse",
                   "executionRunId": run_id, "status": "PASS_STAGING_TRANSACTIONAL_REHEARSAL", "changesCommitted": False,
                   "fullRollbackVerified": True, "temporaryPrivilegesRemoved": True, "productionDeployment": False,
                   "planDigest": plan, "beforeDigest": before}
        control = {"operatorSourceSha": source, "applicationSourceSha": runner.APPLICATION_SOURCE, "operation": "rehearse",
                   "runId": run_id, "status": "PASS", "executionStatus": "Succeeded", "ownedJobAndSecretRemoved": True}
        for missing in [None, "operation-receipt.json", "job-control.json"]:
            with self.subTest(missing=missing):
                def gh(argv, **kwargs):
                    if argv[1] == "api":
                        return subprocess.CompletedProcess(argv, 0, json.dumps(run), "")
                    self.assertEqual(argv[:4], ["gh", "run", "download", run_id])
                    self.assertEqual(argv[argv.index("--name") + 1], "ue-staging-forward-upgrade-rehearse-123")
                    directory = pathlib.Path(argv[argv.index("--dir") + 1])
                    for name, value in [("operation-receipt.json", receipt), ("job-control.json", control)]:
                        if name != missing:
                            (directory / name).write_text(json.dumps(value))
                    return subprocess.CompletedProcess(argv, 0, "", "")
                with patch.dict(runner.os.environ, {"REHEARSAL_RUN_ID": run_id, "EXPECTED_PLAN": plan, "EXPECTED_BEFORE": before}), patch.object(runner.subprocess, "run", side_effect=gh), patch.object(runner, "azure") as azure:
                    if missing:
                        with self.assertRaisesRegex(runner.AzureFailure, "unreadable"):
                            runner.require_rehearsal(source)
                    else:
                        self.assertEqual(runner.require_rehearsal(source), run_id)
                    azure.assert_not_called()

    def test_cutover_waits_for_correct_revision_image_and_runtime_source(self):
        healthy = {"healthState": "Healthy", "runningState": "Running"}
        def response(host, path):
            return {"gitSha": runner.APPLICATION_SOURCE} if path == "/api/version" else {"status": "healthy"}
        with patch.object(runner, "candidate_revision", return_value=healthy), patch.object(runner, "http_json", side_effect=response) as http, patch.object(runner, "azure", return_value="") as azure:
            result = runner.settle_existing_revision(attempts=1)
            self.assertTrue(result["liveVersionAndHealthVerified"])
            self.assertEqual(result["trafficPercent"], 100)
            self.assertEqual(result["baseReleaseAcceptance"], "NOT_PROVEN_BY_ROLLOUT")
            self.assertEqual(http.call_args_list[0].args, (runner.TARGET_REVISION + "." + runner.STAGING_DOMAIN, "/api/version"))
            self.assertIn(runner.TARGET_REVISION + "=100", azure.call_args.args)
        failed_activation = {"healthState": "Unhealthy", "runningState": "ActivationFailed"}
        with patch.object(runner, "candidate_revision", side_effect=[failed_activation, healthy]), patch.object(runner, "http_json", side_effect=response), patch.object(runner, "azure", return_value="") as azure:
            runner.settle_existing_revision(attempts=1)
            self.assertEqual(azure.call_args_list[0].args[:3], ("containerapp", "revision", "restart"))
            self.assertIn(runner.TARGET_REVISION, azure.call_args_list[0].args)
            self.assertEqual(azure.call_args_list[1].args[:4], ("containerapp", "ingress", "traffic", "set"))
        for properties, body in [({"healthState": "Unhealthy", "runningState": "Running"}, {}),
                                 (healthy, {"gitSha": "wrong-source"}),
                                 (healthy, {"gitSha": runner.APPLICATION_SOURCE, "status": "degraded"})]:
            with self.subTest(properties=properties, body=body), patch.object(runner, "candidate_revision", return_value=properties), patch.object(runner, "http_json", return_value=body), patch.object(runner.time, "sleep"), patch.object(runner, "azure") as azure:
                with self.assertRaises((AssertionError, runner.AzureFailure)):
                    runner.settle_existing_revision(attempts=1)
                azure.assert_not_called()

    def test_apply_preflight_rejects_changed_image_or_prior_traffic_before_any_database_job(self):
        wrong = {"active": True, "template": {"containers": [{"image": "unqualified-image"}]}}
        with patch.object(runner, "azure", return_value=json.dumps(wrong)) as azure, self.assertRaisesRegex(AssertionError, "IMAGE_PROVENANCE_REFUSED"):
            runner.prepare_apply_cutover()
        self.assertTrue(all("create" not in call.args for call in azure.call_args_list))
        with patch.object(runner, "candidate_revision"), patch.object(runner, "azure", return_value=json.dumps([{"revisionName": "different-revision", "weight": 100}])) as azure, self.assertRaisesRegex(AssertionError, "PRIOR_TRAFFIC_CHANGED"):
            runner.prepare_apply_cutover()
        self.assertTrue(all("create" not in call.args for call in azure.call_args_list))

    def test_apply_requires_successful_same_source_rehearsal_rollback_cleanup_and_digests(self):
        source, plan, before, run_id = "a" * 40, "b" * 64, "c" * 64, "123"
        run = {"id": 123, "path": ".github/workflows/ue-v2-staging-forward-upgrade.yml", "head_branch": "main",
               "head_sha": source, "event": "workflow_dispatch", "status": "completed", "conclusion": "success",
               "repository": {"full_name": "anungis437/nzila-os"}}
        receipt = {"operatorSourceSha": source, "applicationSourceSha": runner.APPLICATION_SOURCE, "operation": "rehearse",
                   "executionRunId": run_id, "status": "PASS_STAGING_TRANSACTIONAL_REHEARSAL", "changesCommitted": False,
                   "fullRollbackVerified": True, "temporaryPrivilegesRemoved": True, "productionDeployment": False,
                   "planDigest": plan, "beforeDigest": before}
        control = {"operatorSourceSha": source, "applicationSourceSha": runner.APPLICATION_SOURCE, "operation": "rehearse",
                   "runId": run_id, "status": "PASS", "executionStatus": "Succeeded", "ownedJobAndSecretRemoved": True}
        runner.validate_rehearsal(run, receipt, control, source, run_id, plan, before)
        for index, key, value in [(0, "head_sha", "d" * 40), (0, "head_branch", "another"), (0, "conclusion", "failure"),
                                  (0, "path", ".github/workflows/unrelated.yml"), (1, "operation", "preflight"),
                                  (1, "changesCommitted", True), (1, "fullRollbackVerified", False), (1, "planDigest", "d" * 64),
                                  (1, "beforeDigest", "d" * 64), (2, "ownedJobAndSecretRemoved", False), (2, "executionStatus", "Failed")]:
            records = copy.deepcopy([run, receipt, control]); records[index][key] = value
            with self.subTest(index=index, key=key), self.assertRaises(AssertionError):
                runner.validate_rehearsal(*records, source, run_id, plan, before)

    def test_native_job_schema_uses_secret_references_and_pinned_staging_boundaries(self):
        spec = runner.job_spec("qualified-image", "synthetic-private-value", "a" * 40, "rehearse", "123", "ue-v2-forward-123")
        props = spec["properties"]
        self.assertEqual(spec["location"], "canadacentral")
        self.assertIn(runner.GROUP, props["environmentId"])
        self.assertEqual(props["configuration"]["replicaRetryLimit"], 0)
        env = {x["name"]: x for x in props["template"]["containers"][0]["env"]}
        self.assertEqual(env["PGPASSWORD"], {"name": "PGPASSWORD", "secretRef": runner.ADMIN_SECRET_NAME})
        self.assertEqual(env["PGDATABASE"]["value"], "ue_v2_staging")
        self.assertNotIn("synthetic-private-value", json.dumps(props["template"]))

    def test_private_configuration_is_removed_and_never_becomes_an_argument_or_artifact(self):
        env = {"GITHUB_REF": "refs/heads/main", "GITHUB_REPOSITORY": "anungis437/nzila-os", "GITHUB_RUN_ID": "123",
               "GITHUB_SHA": "a" * 40, "OPERATION": "preflight", "PG_ADMIN_PASSWORD": "synthetic-private-value",
               "OPERATOR_IMAGE": "nzilaventuresacr.azurecr.io/nzila-os-union-eyes-v2@sha256:" + "b" * 64}
        manifests = []
        receipt = {"executionRunId": "123", "operatorSourceSha": env["GITHUB_SHA"],
                   "applicationSourceSha": runner.APPLICATION_SOURCE, "operation": "preflight",
                   "status": "PASS_STAGING_SOURCE_AND_ROLLED_BACK_METADATA_PREFLIGHT", "planDigest": "c" * 64, "beforeDigest": "d" * 64}
        def azure(*args, **kwargs):
            self.assertNotIn(env["PG_ADMIN_PASSWORD"], repr(args))
            if args[0] == "account": return runner.SUBSCRIPTION
            if "create" in args:
                manifest = pathlib.Path(args[args.index("--yaml") + 1]); manifests.append(manifest)
                self.assertEqual(manifest.stat().st_mode & 0o777, 0o600)
                spec = json.loads(manifest.read_text())
                self.assertEqual(spec["properties"]["configuration"]["secrets"][0]["value"], env["PG_ADMIN_PASSWORD"])
                return ""
            if "start" in args: return "ue-v2-forward-123-abc"
            if "execution" in args: return "Succeeded"
            if "logs" in args: return "UE_UPGRADE_RECEIPT " + json.dumps(receipt)
            if "show" in args: return json.dumps({"runId": "123", "scope": "staging-forward-upgrade"})
            if "delete" in args: return ""
            self.fail("Unexpected Azure operation")
        cwd = runner.os.getcwd()
        try:
            with tempfile.TemporaryDirectory() as tmp, patch.dict(runner.os.environ, env, clear=True), patch.object(runner, "azure", side_effect=azure), contextlib.redirect_stdout(io.StringIO()):
                runner.os.chdir(tmp)
                with bound_operator_artifact(tmp) as (artifact,file):
                    receipt.update(sourceAdmissionSha256=artifact["sourceAdmissionSha256"],changeRecordSha256=artifact["changeRecordSha256"],operatorBindingSha256=runner.os.environ["OPERATOR_BINDING_SHA256"],applicationImageRef=artifact["applicationImageRef"])
                    runner.main()
                self.assertTrue(manifests and all(not p.exists() for p in manifests))
                outputs = list(pathlib.Path("artifacts").rglob("*"))
                for path in outputs:
                    if path.is_file(): self.assertNotIn(env["PG_ADMIN_PASSWORD"], path.read_text())
                self.assertTrue(json.loads(pathlib.Path("artifacts/ue-v2-forward-upgrade/job-control.json").read_text())["ownedJobAndSecretRemoved"])
        finally:
            runner.os.chdir(cwd)

    def test_receipts_are_structured_and_incomplete_output_is_not_a_receipt(self):
        receipt = {"status": "PASS_READ_ONLY_PREFLIGHT", "executionRunId": "123"}
        raw = json.dumps({"Log": "UE_UPGRADE_RECEIPT " + json.dumps(receipt)})
        self.assertEqual(runner.extract_receipts(raw), [receipt])
        self.assertEqual(runner.extract_receipts(json.dumps([{"Log_s": "UE_UPGRADE_RECEIPT " + json.dumps(receipt)}])), [receipt])
        self.assertEqual(runner.extract_receipts('UE_UPGRADE_RECEIPT {"status":"PASS"'), [])
        self.assertEqual(runner.extract_receipts('UE_UPGRADE_RECEIPT "PASS"'), [])

    def test_wrong_repository_branch_image_and_operation_never_contact_azure(self):
        base = {"GITHUB_REF": "refs/heads/main", "GITHUB_REPOSITORY": "anungis437/nzila-os", "GITHUB_RUN_ID": "123",
                "GITHUB_SHA": "a" * 40, "OPERATION": "rehearse", "PG_ADMIN_PASSWORD": "synthetic-not-a-real-secret",
                "OPERATOR_IMAGE": "nzilaventuresacr.azurecr.io/nzila-os-union-eyes-v2@sha256:" + "b" * 64}
        for key, value in [("GITHUB_REF", "refs/heads/production"), ("GITHUB_REPOSITORY", "another/repo"),
                           ("OPERATOR_IMAGE", "production.azurecr.io/app:latest"), ("OPERATION", "rebuild")]:
            with self.subTest(key=key), tempfile.TemporaryDirectory() as tmp, patch.dict(runner.os.environ, {**base, key: value}, clear=True), bound_operator_artifact(tmp), patch.object(runner, "azure") as azure:
                with self.assertRaises(AssertionError):
                    runner.main()
                azure.assert_not_called()

    def test_provider_errors_never_serialize_secret_arguments(self):
        secret = "synthetic-protected-value"
        completed = subprocess.CompletedProcess([], 1, "", "ERROR: (Forbidden) denied")
        with patch.object(runner.subprocess, "run", return_value=completed):
            with self.assertRaises(runner.AzureFailure) as raised:
                runner.azure("containerapp", "job", "create", "--secrets", "password=" + secret)
        self.assertNotIn(secret, str(raised.exception))
        self.assertIn("Forbidden", str(raised.exception))

    def test_timeouts_never_serialize_secret_arguments(self):
        secret = "synthetic-protected-value"
        timeout = subprocess.TimeoutExpired(["az", "--secrets", "password=" + secret], 5)
        with patch.object(runner.subprocess, "run", side_effect=timeout):
            with self.assertRaises(runner.AzureFailure) as raised:
                runner.azure("containerapp", "job", "create", "--secrets", "password=" + secret)
        self.assertNotIn(secret, str(raised.exception))

    def test_cleanup_refuses_unowned_job_and_persists_failure_without_secret(self):
        env = {"GITHUB_REF": "refs/heads/main", "GITHUB_REPOSITORY": "anungis437/nzila-os", "GITHUB_RUN_ID": "123",
               "GITHUB_SHA": "a" * 40, "OPERATION": "rehearse", "PG_ADMIN_PASSWORD": "synthetic-protected-value",
               "OPERATOR_IMAGE": "nzilaventuresacr.azurecr.io/nzila-os-union-eyes-v2@sha256:" + "b" * 64}
        for tags in ['{"runId":"another-run","scope":"staging-forward-upgrade"}', 'null', 'malformed']:
            with self.subTest(tags=tags), tempfile.TemporaryDirectory() as tmp:
                calls = []
                def azure(*args, **kwargs):
                    calls.append(args)
                    if args[0] == "account":
                        return runner.SUBSCRIPTION
                    if "create" in args:
                        raise runner.AzureFailure("Synthetic creation failure")
                    if "show" in args:
                        return tags
                    self.fail("An unowned job must never be deleted")
                cwd = runner.os.getcwd()
                try:
                    runner.os.chdir(tmp)
                    with patch.dict(runner.os.environ, env, clear=True), bound_operator_artifact(tmp), patch.object(runner, "azure", side_effect=azure):
                        with self.assertRaises(runner.AzureFailure):
                            runner.main()
                    raw = pathlib.Path("artifacts/ue-v2-forward-upgrade/job-control.json").read_text()
                    self.assertEqual(json.loads(raw)["status"], "FAIL_OWNED_JOB_CLEANUP_UNCONFIRMED")
                    self.assertEqual(json.loads(raw)["failure"], "Synthetic creation failure")
                    self.assertNotIn(env["PG_ADMIN_PASSWORD"], raw)
                    self.assertFalse(any("delete" in args for args in calls))
                finally:
                    runner.os.chdir(cwd)

    def test_bound_operator_artifact_selects_only_the_exact_digest_bound_application_and_keeps_operator_separate(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(runner.os.environ,{"GITHUB_SHA":"a"*40},clear=True), bound_operator_artifact(tmp) as (binding,file):
            selected=runner.configure_verified_operator_binding()
            self.assertEqual(selected,binding)
            self.assertEqual(runner.APPLICATION_SOURCE,binding["applicationSourceSha"])
            self.assertEqual(runner.TARGET_REVISION,runner.APP_NAME+"--rel"+binding["applicationSourceSha"][:10])
            self.assertNotEqual(selected["operatorSourceSha"],selected["applicationSourceSha"])

    def test_missing_or_changed_artifact_cannot_reach_azure_even_when_environment_names_a_candidate(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(runner.os.environ,{"RUNNER_TEMP":tmp,"GITHUB_SHA":"a"*40,"APPLICATION_SOURCE":"c"*40},clear=True), patch.object(runner,"azure") as azure:
            with self.assertRaises(AssertionError):runner.configure_verified_operator_binding()
            azure.assert_not_called()
        with tempfile.TemporaryDirectory() as tmp, patch.dict(runner.os.environ,{"GITHUB_SHA":"a"*40},clear=True), bound_operator_artifact(tmp) as (_,file), patch.object(runner,"azure") as azure:
            file.write_text('{"changed":true}')
            with self.assertRaisesRegex(AssertionError,"ARTIFACT_CHANGED"):runner.configure_verified_operator_binding()
            azure.assert_not_called()

    def test_qualification_wrong_operator_predecessor_scope_or_image_artifacts_refuse_before_azure(self):
        changes=[("schema","UE_STAGING_FORWARD_OPERATOR_QUALIFICATION_BINDING/1"),("qualificationOnly",True),("operatorSourceSha","b"*40),
                 ("predecessorApplicationSourceSha","b"*40),("applicationImageRef","production.azurecr.io/app:latest"),("changeId","CHG-2026-9999")]
        for key,value in changes:
            with self.subTest(key=key), tempfile.TemporaryDirectory() as tmp, patch.dict(runner.os.environ,{"GITHUB_SHA":"a"*40},clear=True), bound_operator_artifact(tmp) as (binding,file), patch.object(runner,"azure") as azure:
                binding[key]=value;file.write_text(json.dumps(binding));runner.os.environ["OPERATOR_BINDING_SHA256"]=hashlib.sha256(file.read_bytes()).hexdigest()
                with self.assertRaises(AssertionError):runner.configure_verified_operator_binding()
                azure.assert_not_called()

    def test_bound_artifact_cannot_use_a_symlink_or_an_external_temporary_root(self):
        with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryDirectory() as other, patch.dict(runner.os.environ,{"GITHUB_SHA":"a"*40},clear=True), bound_operator_artifact(tmp) as (_,file):
            outside=pathlib.Path(other)/file.name;outside.write_bytes(file.read_bytes());file.unlink();file.symlink_to(outside)
            with self.assertRaises(AssertionError):runner.configure_verified_operator_binding()

    def test_actual_predecessor_source_and_image_are_rechecked_before_apply_can_create_a_job(self):
        def azure(*args,**kwargs):
            if args[:2]==("containerapp","show"):return json.dumps([{"revisionName":runner.PRIOR_REVISION,"weight":100}])
            if args[:3]==("containerapp","revision","show"):return json.dumps([runner.APPROVED_PREDECESSOR_IMAGE])
            self.fail("Only predecessor read operations are allowed")
        with patch.object(runner,"candidate_revision"),patch.object(runner,"http_json",return_value={"gitSha":runner.APPROVED_PREDECESSOR_SOURCE}),patch.object(runner,"azure",side_effect=azure) as observed:
            runner.prepare_apply_cutover()
            self.assertFalse(any("create" in call.args for call in observed.call_args_list))
        with patch.object(runner,"candidate_revision"),patch.object(runner,"http_json",return_value={"gitSha":runner.APPROVED_PREDECESSOR_SOURCE}),patch.object(runner,"azure",side_effect=[json.dumps([{"revisionName":runner.PRIOR_REVISION,"weight":100}]),json.dumps(["wrong-image"])]) as observed:
            with self.assertRaisesRegex(AssertionError,"PRIOR_LIVE_IMAGE_CHANGED"):runner.prepare_apply_cutover()
            self.assertFalse(any("create" in call.args for call in observed.call_args_list))


if __name__ == "__main__":
    unittest.main()
