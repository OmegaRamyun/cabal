import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  CAMPAIGN_DISCLOSURE,
  CAMPAIGN_JOIN_PLACEHOLDER,
  buildCampaignAnnouncement,
} from '../src/discord.mjs';

const CAMPAIGN_A = Object.freeze({
  id: 'camp-a',
  game: {
    name: 'Butterfly Revolver',
    links: { steam: 'https://store.steampowered.com/app/123', itch: '' },
    tags: ['action'],
  },
  title: 'Launch push',
  anchorPost: {
    platform: 'x',
    url: 'https://x.com/cabal_dev/status/123',
    text: 'Butterfly Revolver is out!',
    author: '@cabal_dev',
  },
  window: 'Nov 23–30',
  members: [
    { name: 'Dev One', handle: '@dev1', status: 'posted', quoteUrl: 'https://x.com/dev1/status/1' },
    { name: 'Dev Two', handle: '@dev2', status: 'pending' },
  ],
  createdAt: '2026-11-22T00:00:00Z',
});

const CAMPAIGN_B = Object.freeze({
  id: 'camp-b',
  game: { name: 'DeadlineFloat', links: {}, tags: ['tool'] },
  title: 'Second push',
  anchorPost: {
    platform: 'x',
    url: 'https://x.com/other/status/999',
    text: 'DeadlineFloat update!',
    author: '@other',
  },
  window: 'Dec 1–7',
  members: [],
  createdAt: '2026-11-22T00:00:00Z',
});

describe('campaign checklist key namespacing', () => {



});

describe('campaign checklist items', () => {


});

describe('campaign announcement payload', () => {
  it('contains the game name, anchor URL, and disclosure line', () => {
    const payload = buildCampaignAnnouncement(CAMPAIGN_A);
    const haystack = [
      payload.content,
      ...payload.embeds.map((e) => e.description ?? ''),
      ...payload.embeds.flatMap((e) => (e.fields ?? []).map((f) => f.value)),
      ...payload.embeds.map((e) => e.footer?.text ?? ''),
    ].join('\n');

    assert.ok(haystack.includes('Butterfly Revolver'), 'game name present');
    assert.ok(
      haystack.includes('https://x.com/cabal_dev/status/123'),
      'anchor URL present'
    );
    assert.ok(haystack.includes(CAMPAIGN_DISCLOSURE), 'disclosure line present');
  });

  it('announces the window and the join placeholder', () => {
    const payload = buildCampaignAnnouncement(CAMPAIGN_A);
    assert.ok(payload.content.includes('Nov 23–30'));
    assert.ok(payload.content.includes(CAMPAIGN_JOIN_PLACEHOLDER));
    assert.equal(CAMPAIGN_JOIN_PLACEHOLDER, 'Open the campaign link to join');
  });

  it('is shaped for buildPayload (content + embeds, Discord limits respected)', () => {
    const payload = buildCampaignAnnouncement(CAMPAIGN_A);
    assert.equal(typeof payload.content, 'string');
    assert.ok(Array.isArray(payload.embeds));
    assert.ok(payload.embeds.length >= 1);
    assert.ok(payload.content.length <= 2000);
    assert.equal(payload.embeds[0].title, 'Butterfly Revolver');
  });

  it('handles a bare campaign without throwing', () => {
    const payload = buildCampaignAnnouncement(CAMPAIGN_B);
    assert.ok(payload.content.includes('DeadlineFloat'));
    assert.ok(payload.content.includes('https://x.com/other/status/999'));
    assert.equal(payload.embeds[0].footer?.text, CAMPAIGN_DISCLOSURE);
    const empty = buildCampaignAnnouncement();
    assert.equal(typeof empty.content, 'string');
    assert.ok(Array.isArray(empty.embeds));
    assert.equal(empty.embeds[0].footer?.text, CAMPAIGN_DISCLOSURE);
  });
});

describe('existing checklist exports unchanged', () => {
});

describe('campaign checklist persistence (V36)', () => {
  const memoryStorage = () => {
    const m = new Map();
    return {
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => m.set(k, String(v)),
      removeItem: (k) => m.delete(k),
    };
  };


});
