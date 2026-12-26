#!/usr/bin/env python3
"""Check profile selection, real upstream args composition, and output preservation.

Only temporary fixture directories are written. No Chromium build is required.
"""

import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

from breezer_build_profile import gn_overrides, output_directory


ROOT = Path(__file__).resolve().parent.parent


def assignments(text):
    return dict(re.findall(r"^\s*(\w+)\s*=\s*([^\n#]+?)\s*(?:#.*)?$", text, re.MULTILINE))


class BuildProfileTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="breezer-build-profile-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.stage = self.root / "stage with spaces"
        (self.stage / "devutils").mkdir(parents=True)
        (self.stage / "helium-chromium").mkdir()
        upstream = ROOT / "upstream/helium-macos"
        for name in ("env.sh", "flags.macos.gn", "devutils/shared.sh", "helium-chromium/flags.gn"):
            shutil.copyfile(upstream / name, self.stage / name)
        self.tree = self.stage / "build/src"
        self.default = self.tree / "out/Default"
        self.default.mkdir(parents=True)
        (self.stage / "build/.breezer-prepared").write_text("fixture marker\n")
        (self.default / "compiled-object").write_bytes(b"existing object\x00\xff")
        (self.default / "args.gn").write_text("existing developer args\n")
        source = (ROOT / "script/build_and_run.sh").read_text()
        selection = 'if [[ -z "${BREEZER_BUILD_PROFILE:-}" ]]; then'
        self.selection = selection + source.split(selection, 1)[1].split('\nif [[ "$(uname -s)"', 1)[0]
        overrides = 'BREEZER_PROFILE_ARGS="'
        self.overrides = overrides + source.split(overrides, 1)[1].split('\nif [[ "$BREEZER_MODE" == --check', 1)[0]
        output = 'BREEZER_UPSTREAM_ENV="'
        self.output = output + source.split(output, 1)[1].split('\nBREEZER_OMNIBOX_PREPARED=', 1)[0]
        # Upstream build functions are sourced after the prepared-input checks; keep
        # the profile output directory that env.sh would otherwise reset.
        upstream = 'BREEZER_PROFILE_OUT_DIR="$_out_dir"'
        self.upstream = upstream + source.split(upstream, 1)[1].split('\nif [[ -f "$BREEZER_PREPARED" ]]', 1)[0]
        config = 'write_gn_args "$_arch" release'
        self.config = config + source.split(config, 1)[1].split('\ngn_gen\n', 1)[0]

    def run_config(self, extra=None):
        env = {key: value for key, value in os.environ.items()
               if key not in ("BREEZER_BUILD_PROFILE", "BREEZER_DEVELOPMENT_BUILD", "BREEZER_OUT_DIR")}
        env.update(BREEZER_ROOT=str(ROOT), BREEZER_PYTHON=sys.executable, _root_dir=str(self.stage))
        env.update(extra or {})
        shell = "set -euo pipefail\n" + "\n".join((self.selection, self.overrides, self.output, self.upstream, self.config))
        return subprocess.run(["bash", "-c", shell], env=env, capture_output=True, text=True)

    def test_upstream_and_legacy_development_remain_compatible(self):
        for env, official, pgo in (({}, "true", "2"), ({"BREEZER_DEVELOPMENT_BUILD": "1"}, "false", "0"),
                                   ({"BREEZER_BUILD_PROFILE": "development"}, "false", "0")):
            with self.subTest(env=env):
                result = self.run_config(env)
                self.assertEqual(result.returncode, 0, result.stderr)
                args = assignments((self.default / "args.gn").read_text())
                self.assertEqual(args["is_official_build"], official)
                self.assertEqual(args["chrome_pgo_phase"], pgo)
                self.assertNotIn("dcheck_always_on", args)
        self.assertEqual((self.default / "compiled-object").read_bytes(), b"existing object\x00\xff")

    def test_performance_is_separate_and_only_changes_the_intended_args(self):
        before = {path.name: path.read_bytes() for path in self.default.iterdir()}
        result = self.run_config({"BREEZER_BUILD_PROFILE": "release-performance"})
        self.assertEqual(result.returncode, 0, result.stderr)
        performance = self.tree / "out/ReleasePerformance"
        actual = assignments((performance / "args.gn").read_text())
        self.assertEqual({key: actual[key] for key in assignments(gn_overrides("release-performance"))}, {
            "is_official_build": "false", "chrome_pgo_phase": "0", "symbol_level": "0",
            "enable_precompiled_headers": "false", "is_debug": "false",
            "dcheck_always_on": "false", "enable_expensive_dchecks": "false",
        })
        upstream = assignments((self.stage / "helium-chromium/flags.gn").read_text()
                               + (self.stage / "flags.macos.gn").read_text())
        upstream.update(target_cpu='"arm64"' if os.uname().machine == "arm64" else '"x64"', chrome_pgo_phase="2")
        changed = {key for key in upstream.keys() | actual.keys() if upstream.get(key) != actual.get(key)}
        self.assertEqual(changed - {"cc_wrapper"}, {
            "is_official_build", "chrome_pgo_phase", "symbol_level", "enable_precompiled_headers",
            "dcheck_always_on", "enable_expensive_dchecks",
        })
        self.assertEqual({path.name: path.read_bytes() for path in self.default.iterdir()}, before)

    def test_pgo_preserves_release_output_and_only_adds_profile_use(self):
        self.assertEqual(assignments(gn_overrides("pgo-performance")), {
            **assignments(gn_overrides("release-performance")), "chrome_pgo_phase": "2",
        })
        self.assertEqual(output_directory(self.tree, "pgo-performance"), (self.tree / "out/PGOPerformance").resolve())
        result = self.run_config({"BREEZER_BUILD_PROFILE": "pgo-performance"})
        self.assertEqual(result.returncode, 0, result.stderr)
        actual = assignments((self.tree / "out/PGOPerformance/args.gn").read_text())
        self.assertEqual(actual["chrome_pgo_phase"], "2")
        self.assertEqual(actual["dcheck_always_on"], "false")
        for path in ("out/Default", "out/ReleasePerformance", "out/ReleasePerformance/nested"):
            with self.assertRaises(ValueError):
                output_directory(self.tree, "pgo-performance", path)

    def test_custom_output_after_upstream_env_is_respected(self):
        result = self.run_config({"BREEZER_BUILD_PROFILE": "release-performance", "BREEZER_OUT_DIR": "out/Perf with spaces"})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.tree / "out/Perf with spaces/args.gn").is_file())
        self.assertFalse((self.tree / "out/ReleasePerformance").exists())
        self.assertEqual((self.default / "args.gn").read_text(), "existing developer args\n")

    def test_thinlto_keeps_pgo_and_uses_an_independent_output(self):
        profile = "thinlto-performance"
        settings = {"use_lld": "true", "use_thin_lto": "true",
                    "thin_lto_enable_optimizations": "true", "concurrent_links": "-1"}
        self.assertEqual(assignments(gn_overrides(profile)),
                         {**assignments(gn_overrides("pgo-performance")), **settings})
        result = self.run_config({"BREEZER_BUILD_PROFILE": profile})
        self.assertEqual(result.returncode, 0, result.stderr)
        actual = assignments((self.tree / "out/ThinLTOPerformance/args.gn").read_text())
        self.assertEqual(actual["chrome_pgo_phase"], "2")
        self.assertEqual(actual["is_official_build"], "false")
        self.assertEqual({key: actual[key] for key in settings}, settings)
        for name in ("Default", "ReleasePerformance", "PGOPerformance", "PCMacPerformance"):
            directory = self.tree / "out" / name
            directory.mkdir(exist_ok=True)
            alias = self.tree / "out" / ("alias-" + name)
            alias.symlink_to(directory, target_is_directory=True)
            for path in (directory, alias, alias / "child"):
                with self.subTest(path=path), self.assertRaises(ValueError):
                    output_directory(self.tree, profile, path)

    def test_independent_copy_of_default_can_be_reconfigured_without_removing_objects(self):
        performance = self.tree / "out/ReleasePerformance"
        shutil.copytree(self.default, performance)
        result = self.run_config({"BREEZER_BUILD_PROFILE": "release-performance"})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(assignments((performance / "args.gn").read_text())["dcheck_always_on"], "false")
        self.assertEqual((performance / "compiled-object").read_bytes(), b"existing object\x00\xff")
        self.assertEqual((self.default / "args.gn").read_text(), "existing developer args\n")

    def test_refuses_default_alias_escape_invalid_profile_and_conflicting_legacy_flag(self):
        alias = self.tree / "out/default-alias"
        alias.symlink_to(self.default, target_is_directory=True)
        for extra in ({"BREEZER_OUT_DIR": "out/Default"}, {"BREEZER_OUT_DIR": str(self.default)},
                      {"BREEZER_OUT_DIR": "out/other/../Default"}, {"BREEZER_OUT_DIR": "out/default-alias"},
                      {"BREEZER_OUT_DIR": "out/Default/Performance"}, {"BREEZER_OUT_DIR": "out/default-alias/Performance"},
                      {"BREEZER_OUT_DIR": "out"}, {"BREEZER_OUT_DIR": "../elsewhere"},
                      {"BREEZER_BUILD_PROFILE": "typo"}, {"BREEZER_DEVELOPMENT_BUILD": "1"}):
            with self.subTest(extra=extra):
                result = self.run_config({"BREEZER_BUILD_PROFILE": "release-performance", **extra})
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual((self.default / "args.gn").read_text(), "existing developer args\n")

    def test_missing_preparation_marker_preserves_all_outputs(self):
        (self.stage / "build/.breezer-prepared").unlink()
        result = self.run_config({"BREEZER_BUILD_PROFILE": "release-performance"})
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Existing output is preserved", result.stderr)
        self.assertFalse((self.tree / "out/ReleasePerformance").exists())
        self.assertEqual((self.default / "compiled-object").read_bytes(), b"existing object\x00\xff")

    def test_compiled_filter_build_requires_isolation_and_build_only_before_staging(self):
        source = (ROOT / "script/build_and_run.sh").read_text()
        anchor = 'BREEZER_STAGE="'
        guard = anchor + source.split(anchor, 1)[1].split('\nmkdir -p "$BREEZER_STAGE"', 1)[0]
        project = self.root / "guard project"
        for name in ("script/apply_breezer_frame_budget.py", "features/performance/frame-budget/pins.json"):
            target = project / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, target)
        default = project / "build/helium-macos"
        default.mkdir(parents=True)
        sentinel = default / "compiled-object"
        sentinel.write_bytes(b"preserved compiled cache")
        alias = self.root / "default stage alias"
        alias.symlink_to(default, target_is_directory=True)
        separate = project / "build/isolated stage"
        env = {key: value for key, value in os.environ.items()
               if key not in ("BREEZER_BUILD_DIR", "BREEZER_COMPILED_FILTERS", "BREEZER_MODE",
                              "BREEZER_FRAME_BUDGET_EXPERIMENT", "BREEZER_FRAME_BUDGET_PRIVATE_COPY")}
        env.update(BREEZER_ROOT=str(project), BREEZER_PYTHON=sys.executable,
                   BREEZER_COMPILED_FILTERS=str(self.root / "artifacts"))
        shell = ('set -euo pipefail\n' + guard
                 + '\nmkdir -p "$BREEZER_STAGE"\nprintf staged > "$BREEZER_STAGE/after-guard"\n')
        cases = [(stage, "--build-only") for stage in (
            None, default, default / "nested", alias, alias / "nested", project,
        )] + [(separate, mode) for mode in ("run", "--install", "--verify", "--debug", "--logs", "--telemetry")]
        for stage, mode in cases:
            with self.subTest(stage=stage, mode=mode):
                extra = {"BREEZER_MODE": mode}
                if stage is not None:
                    extra["BREEZER_BUILD_DIR"] = str(stage)
                result = subprocess.run(["bash", "-c", shell], env={**env, **extra}, capture_output=True, text=True)
                self.assertNotEqual(result.returncode, 0, "Unsafe staging was accepted")
                self.assertFalse((default / "after-guard").exists())
                self.assertEqual(sentinel.read_bytes(), b"preserved compiled cache")
        result = subprocess.run(["bash", "-c", shell], env={**env, "BREEZER_MODE": "--build-only",
                                "BREEZER_BUILD_DIR": str(separate)}, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((separate / "after-guard").read_text(), "staged")
        self.assertEqual(sentinel.read_bytes(), b"preserved compiled cache")

    def test_cli_only_prints_configuration_and_paths(self):
        helper = ROOT / "script/breezer_build_profile.py"
        result = subprocess.run([sys.executable, str(helper), "--profile", "release-performance"], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, gn_overrides("release-performance"))
        nonexistent = self.root / "not prepared"
        expected = output_directory(nonexistent, "release-performance")
        result = subprocess.run([sys.executable, str(helper), "--profile", "release-performance", "--source-dir", str(nonexistent)],
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), str(expected))
        self.assertFalse(nonexistent.exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)
