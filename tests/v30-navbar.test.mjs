import test from 'node:test';
import assert from 'node:assert/strict';
import { navItemForView } from '../app.js';

test('navItemForView: home is the default', () => {
  assert.equal(navItemForView('home'), 'home');
  assert.equal(navItemForView('campaign'), 'home');
  assert.equal(navItemForView('composer'), 'home');
  assert.equal(navItemForView('intro'), 'settings', 'V80p: intro is reached from Settings > About');
  assert.equal(navItemForView('link'), 'home');
  assert.equal(navItemForView(''), 'home');
  assert.equal(navItemForView('nope'), 'home');
});

test('navItemForView: discover stands alone', () => {
  assert.equal(navItemForView('discover'), 'discover');
});

test('navItemForView: settings, terms and legacy tools share the gear (V80p)', () => {
  assert.equal(navItemForView('settings'), 'settings');
  assert.equal(navItemForView('tools'), 'settings');
  assert.equal(navItemForView('terms'), 'settings');
});
