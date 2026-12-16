import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { canSwitchProfile, profileShortcutTarget, switchProfile } from '../../features/ai/extension/profile-chooser.js';

const shortcut = { altKey: true, shiftKey: true, code: 'Digit1' };
const regular = { inIncognitoContext: false };

test('physical profile shortcuts preserve the chooser, space keys and text editing', () => {
  for (let i = 1; i <= 9; i++) {
    assert.equal(profileShortcutTarget({ ...shortcut, code: 'Digit' + i, key: '¡' }), i);
  }
  assert.equal(profileShortcutTarget({ ...shortcut, code: 'BracketRight' }), 0);
  assert.equal(profileShortcutTarget({ ...shortcut, code: 'BracketLeft' }), -1);
  for (const change of [
    { code: 'Digit0' }, { code: 'Numpad1' }, { code: 'KeyP' },
    { ctrlKey: true, altKey: false, shiftKey: false }, { metaKey: true }, { ctrlKey: true },
    { shiftKey: false }, { altKey: false }, { defaultPrevented: true }, { isComposing: true },
    { repeat: true }, { target: { isContentEditable: true } }, { target: { closest: () => ({}) } },
  ]) assert.equal(profileShortcutTarget({ ...shortcut, ...change }), null);
});

test('numbered and cycle commands dispatch immediately and return no profile data', async () => {
  const calls = [];
  const api = {
    extension: regular,
    breezerPrivate: { showProfileChooser: assert.fail, switchProfile(...args) { calls.push(args); return 'ignored'; } },
  };
  assert.equal(canSwitchProfile(api), true);
  assert.deepEqual(calls, []);
  for (let i = -1; i <= 9; i++) {
    const result = switchProfile(i, api);
    assert.deepEqual(calls.pop(), [i]);
    assert.equal(await result, undefined);
  }
});

test('unavailable contexts and non-numeric or out-of-range targets never reach Chromium', async () => {
  const breezerPrivate = { switchProfile: assert.fail };
  for (const api of [
    null, { breezerPrivate }, { extension: { inIncognitoContext: true }, breezerPrivate },
    { extension: regular, breezerPrivate: { showProfileChooser: assert.fail } },
  ]) {
    assert.equal(canSwitchProfile(api), false);
    await assert.rejects(switchProfile(1, api), /unavailable/);
  }
  for (const target of [-2, 10, 0.5, NaN, Infinity, '1', 'Default', {}, true, null, undefined]) {
    await assert.rejects(switchProfile(target, { extension: regular, breezerPrivate }), /unavailable/);
  }
});

test('native denial never retries or falls back to the picker', async () => {
  let calls = 0;
  await assert.rejects(switchProfile(2, {
    extension: regular,
    breezerPrivate: {
      showProfileChooser: assert.fail,
      async switchProfile() { calls++; throw new Error('Unavailable profile'); },
    },
  }), /Unavailable profile/);
  assert.equal(calls, 1);
});

test('native switching uses the guarded picker order and rechecks eligibility after loading', async () => {
  const directory = new URL('../../features/workspace/native/chrome/browser/extensions/api/breezer_private/', import.meta.url);
  const read = name => readFile(new URL(name, directory), 'utf8');
  assert.match(await read('../../../../common/extensions/api/breezer_private.idl'),
    /static void switchProfile\(long target, optional VoidCallback callback\);/);
  assert.match(await read('breezer_private_api.h'),
    /BreezerPrivateSwitchProfileFunction final\s*: public BreezerPrivateFunction[^{]*\{\s*public:\s*DECLARE_EXTENSION_FUNCTION\("breezerPrivate\.switchProfile", UNKNOWN\)/);
  const source = await read('profile_chooser_api.cc');
  const command = source.split('BreezerPrivateSwitchProfileFunction::RunFunction()')[1];
  assert.match(command, /!args\(\)\[0\].is_int\(\)[\s\S]*!GetProfile\(\)->IsRegularProfile\(\) \|\| !GetCommandBrowser\(\)/);
  assert.match(command, /target < -1 \|\| target > 9/);
  assert.match(command, /request_ = \+\+SwitchSequence\(GetProfile\(\)\)[\s\S]*selected == index[\s\S]*LoadProfileByPath/);
  assert.match(command, /OnProfileLoaded\(Profile\* profile\)[\s\S]*request_ != SwitchSequence\(GetProfile\(\)\)[\s\S]*Respond\(NoArguments\(\)\);\s*return;[\s\S]*OpenBrowserWindowForProfile/);
  assert.match(source, /!entry->IsOmitted\(\) && !entry->IsSigninRequired\(\)[\s\S]*GetGuestProfilePath[\s\S]*GetSystemProfilePath/);
  assert.match(command, /GetAllProfilesAttributesSortedByLocalProfileNameWithCheck[\s\S]*std::erase_if[\s\S]*!CanSwitchTo\(entry\)[\s\S]*LoadProfileByPath\(\s*entries\[selected\]->GetPath\(\), \/\*incognito=\*\/false/);
  assert.match(source, /profile->IsRegularProfile\(\) &&\s*IncognitoModePrefs::CanOpenBrowser\(profile\) &&\s*CanSwitchTo\(storage.GetProfileAttributesWithPath/);
  assert.match(command, /OnProfileLoaded\(Profile\* profile\)[\s\S]*!GetCommandBrowser\(\)[\s\S]*!CanOpenRegularProfile\(GetProfile\(\), storage\)[\s\S]*!CanOpenRegularProfile\(profile, storage\)[\s\S]*profiles::OpenBrowserWindowForProfile[\s\S]*\/\*always_create=\*\/false/);
  assert.doesNotMatch(command, /WithArguments|CreateProfileAsync|SwitchToGuestProfile|GetName\(/);
});
