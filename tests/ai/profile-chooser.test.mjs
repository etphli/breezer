import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { canOpenProfileChooser, openProfileChooser } from '../../features/ai/extension/profile-chooser.js';

test('availability is passive and an explicit command immediately invokes only the native picker', async () => {
  const calls = [];
  const api = {
    extension: { inIncognitoContext: false },
    breezerPrivate: { async showProfileChooser(...args) { calls.push(args); } },
  };
  assert.equal(canOpenProfileChooser(api), true);
  assert.deepEqual(calls, []);
  const result = openProfileChooser(api);
  assert.deepEqual(calls, [[]]);
  assert.equal(await result, undefined);
});

test('private and unknown contexts and builds without the picker fail closed', async () => {
  const breezerPrivate = { showProfileChooser: assert.fail };
  for (const api of [
    { extension: { inIncognitoContext: true }, breezerPrivate },
    { breezerPrivate },
    { extension: { inIncognitoContext: false }, breezerPrivate: {} },
    null,
  ]) {
    assert.equal(canOpenProfileChooser(api), false);
    await assert.rejects(openProfileChooser(api), /unavailable/);
  }
});

test('native refusal propagates without retry or fallback navigation', async () => {
  let attempts = 0;
  const api = {
    extension: { inIncognitoContext: false },
    breezerPrivate: { async showProfileChooser() { attempts++; throw new Error('Gesture required'); } },
    tabs: { create: assert.fail },
  };
  await assert.rejects(openProfileChooser(api), /Gesture required/);
  assert.equal(attempts, 1);
});

const directory = new URL('../../features/workspace/native/chrome/browser/extensions/api/breezer_private/', import.meta.url);
const nativeFile = name => readFile(new URL(name, directory), 'utf8');

test('the private API registers the chooser with the shared gesture guard', async () => {
  const build = await nativeFile('BUILD.gn');
  assert.match(build, /"profile_chooser_api\.cc"/);
  assert.match(build, /"\/\/chrome\/browser\/ui\/profiles"/);
  const schema = await nativeFile('../../../../common/extensions/api/breezer_private.idl');
  assert.match(schema, /static void showProfileChooser\(optional VoidCallback callback\);/);
  const header = await nativeFile('breezer_private_api.h');
  const base = header.split('class BreezerPrivateFunction : public ExtensionFunction {')[1].split('};')[0];
  assert.match(base, /protected:(?:(?!private:|public:)[\s\S])*BrowserWindowInterface\* GetCommandBrowser\(\);/);
  assert.match(header, /class BreezerPrivateShowProfileChooserFunction final\s*: public BreezerPrivateFunction \{\s*public:\s*DECLARE_EXTENSION_FUNCTION\("breezerPrivate\.showProfileChooser", UNKNOWN\)/);
  const implementation = await nativeFile('breezer_private_api.cc');
  assert.match(implementation, /BreezerPrivateFunction::GetCommandBrowser\(\) \{\s*if \(!user_gesture\(\)\) \{\s*return nullptr;/);
});

test('native picker requires a regular profile and an authorized command before showing Manage Profiles', async () => {
  const source = await nativeFile('profile_chooser_api.cc');
  const [before, after] = source.split('ProfilePicker::Show(');
  assert.match(before, /!args\(\).empty\(\)\s*\|\|\s*!GetProfile\(\)->IsRegularProfile\(\)\s*\|\|\s*!GetCommandBrowser\(\)\)\s*\{\s*return RespondNow\(Error/);
  assert.match(after, /^ProfilePicker::Params::FromEntryPoint\(\s*ProfilePicker::EntryPoint::kProfileMenuManageProfiles\)\);/);
  assert.match(after, /return RespondNow\(NoArguments\(\)\)/);
});
