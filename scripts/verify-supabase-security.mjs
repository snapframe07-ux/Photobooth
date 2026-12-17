/**
 * Live Cross-Account Security & RLS Verification Script for SnapFrame
 *
 * Tests Guest, User A, and User B against real Supabase PostgreSQL RLS
 * and Storage bucket policies.
 *
 * Usage:
 *   node scripts/test-supabase-security.mjs
 *
 * Optional env vars (if email confirmation is enabled on your Supabase project,
 * provide two existing confirmed test accounts):
 *   TEST_USER_A_EMAIL, TEST_USER_A_PASSWORD
 *   TEST_USER_B_EMAIL, TEST_USER_B_PASSWORD
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

function loadEnvFile(envPath) {
  if (!fs.existsSync(envPath)) return {};
  const result = {};
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
    result[key] = val;
  }
  return result;
}

const fileEnv = loadEnvFile(path.join(projectRoot, '.env.local'));
const SUPABASE_URL = process.env.VITE_SUPABASE_URL || fileEnv.VITE_SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.VITE_SUPABASE_ANON_KEY || fileEnv.VITE_SUPABASE_ANON_KEY;

if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
  console.error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY in .env.local');
  process.exit(1);
}

// Minimal valid 1x1 transparent PNG
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

function makeClient() {
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
}

async function authenticateUser(client, label, envEmail, envPassword) {
  if (envEmail && envPassword) {
    const { data, error } = await client.auth.signInWithPassword({
      email: envEmail,
      password: envPassword
    });
    if (error) throw new Error(`[${label}] signIn failed: ${error.message}`);
    return data.user;
  }

  const ts = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const email = `snapframe.sec.${label.toLowerCase()}.${ts}@gmail.com`;
  const password = `SnapSec!${ts}`;
  const { data, error } = await client.auth.signUp({ email, password });
  if (error) throw new Error(`[${label}] signUp failed: ${error.message}`);
  if (!data.session || !data.user) {
    throw new Error(
      `[${label}] signUp returned no active session (email confirmation may be enabled). ` +
      `Please set TEST_USER_A_EMAIL/PASSWORD and TEST_USER_B_EMAIL/PASSWORD.`
    );
  }
  return data.user;
}

async function run() {
  const results = [];
  const record = (id, category, description, passed, detail) => {
    results.push({ id, category, description, passed, detail });
    const icon = passed ? 'PASS' : 'FAIL';
    console.log(`[${icon}] ${id} (${category}): ${description} -> ${detail}`);
  };

  const guest = makeClient();
  const clientA = makeClient();
  const clientB = makeClient();

  let userA, userB;
  const cleanup = {
    templatesA: [],
    stickersA: [],
    frameFilesA: [],
    stickerFilesA: [],
    frameFilesB: [],
    stickerFilesB: []
  };

  try {
    userA = await authenticateUser(
      clientA,
      'UserA',
      process.env.TEST_USER_A_EMAIL,
      process.env.TEST_USER_A_PASSWORD
    );
    userB = await authenticateUser(
      clientB,
      'UserB',
      process.env.TEST_USER_B_EMAIL,
      process.env.TEST_USER_B_PASSWORD
    );

    // Ensure rows in public.users
    await clientA.from('users').upsert({ user_id: userA.id, email: userA.email }, { onConflict: 'user_id' });
    await clientB.from('users').upsert({ user_id: userB.id, email: userB.email }, { onConflict: 'user_id' });

    // Setup fixtures owned by User A
    const { data: tplPriv, error: errPriv } = await clientA
      .from('templates')
      .insert({
        user_id: userA.id,
        name: 'SecTest Private A',
        design_data: { layers: [] },
        is_shared: false
      })
      .select()
      .single();
    if (errPriv) throw new Error(`Setup private template failed: ${errPriv.message}`);
    cleanup.templatesA.push(tplPriv.template_id);

    const { data: tplPub, error: errPub } = await clientA
      .from('templates')
      .insert({
        user_id: userA.id,
        name: 'SecTest Public A',
        design_data: { layers: [] },
        is_shared: true
      })
      .select()
      .single();
    if (errPub) throw new Error(`Setup public template failed: ${errPub.message}`);
    cleanup.templatesA.push(tplPub.template_id);

    const framePathA = `template-covers/${userA.id}/sectest_${Date.now()}.png`;
    const { error: upFrameErr } = await clientA.storage
      .from('frames')
      .upload(framePathA, TINY_PNG, { contentType: 'image/png' });
    if (upFrameErr) throw new Error(`Setup frame storage upload failed: ${upFrameErr.message}`);
    cleanup.frameFilesA.push(framePathA);

    const stickerPathA = `stickers/${userA.id}/sectest_${Date.now()}.png`;
    const { error: upStkErr } = await clientA.storage
      .from('stickers')
      .upload(stickerPathA, TINY_PNG, { contentType: 'image/png' });
    if (upStkErr) throw new Error(`Setup sticker storage upload failed: ${upStkErr.message}`);
    cleanup.stickerFilesA.push(stickerPathA);

    const { data: stkA, error: errStk } = await clientA
      .from('stickers')
      .insert({
        user_id: userA.id,
        name: 'SecTest Sticker A',
        image_url: `${SUPABASE_URL}/storage/v1/object/public/stickers/${stickerPathA}`,
        is_system_asset: false
      })
      .select()
      .single();
    if (errStk) throw new Error(`Setup sticker DB insert failed: ${errStk.message}`);
    cleanup.stickersA.push(stkA.sticker_id);

    // --- S01: Guest cannot insert template ---
    {
      const { error } = await guest.from('templates').insert({
        user_id: userA.id,
        name: 'Guest Hack',
        design_data: { layers: [] },
        is_shared: true
      });
      record('S01', 'DB RLS (Guest)', 'Guest blocked from inserting template', Boolean(error), error ? error.message : 'ALLOWED (VULNERABLE)');
    }

    // --- S02: Guest reads public template but NOT private template ---
    {
      const { data: pubRows } = await guest.from('templates').select('template_id').eq('template_id', tplPub.template_id);
      const { data: privRows } = await guest.from('templates').select('template_id').eq('template_id', tplPriv.template_id);
      const ok = pubRows?.length === 1 && (!privRows || privRows.length === 0);
      record('S02', 'DB RLS (Guest)', 'Guest reads shared template only, private hidden', ok, `pub=${pubRows?.length || 0}, priv=${privRows?.length || 0}`);
    }

    // --- S03: User B cannot read User A private template ---
    {
      const { data: privRows } = await clientB.from('templates').select('template_id').eq('template_id', tplPriv.template_id);
      const { data: pubRows } = await clientB.from('templates').select('template_id').eq('template_id', tplPub.template_id);
      const ok = pubRows?.length === 1 && (!privRows || privRows.length === 0);
      record('S03', 'DB RLS (Cross-Account)', 'User B cannot read User A private template', ok, `pub=${pubRows?.length || 0}, priv=${privRows?.length || 0}`);
    }

    // --- S04: User B cannot update User A public/private template ---
    {
      const { data: updRows, error } = await clientB
        .from('templates')
        .update({ name: 'Hijacked by B' })
        .eq('template_id', tplPub.template_id)
        .select('template_id');
      const ok = Boolean(error) || !updRows || updRows.length === 0;
      record('S04', 'DB RLS (Cross-Account)', 'User B blocked from updating User A template', ok, error ? error.message : `rows_updated=${updRows?.length || 0}`);
    }

    // --- S05: User A cannot reassign template ownership (user_id) to User B ---
    {
      const { data: updRows, error } = await clientA
        .from('templates')
        .update({ user_id: userB.id })
        .eq('template_id', tplPriv.template_id)
        .select('template_id, user_id');
      const ok = Boolean(error) || !updRows || updRows.length === 0;
      record('S05', 'DB RLS (Ownership)', 'User A blocked from transferring template user_id to User B', ok, error ? error.message : `rows_updated=${updRows?.length || 0}`);
    }

    // --- S06: User B cannot delete User A template ---
    {
      const { data: delRows, error } = await clientB
        .from('templates')
        .delete()
        .eq('template_id', tplPub.template_id)
        .select('template_id');
      const ok = Boolean(error) || !delRows || delRows.length === 0;
      record('S06', 'DB RLS (Cross-Account)', 'User B blocked from deleting User A template', ok, error ? error.message : `rows_deleted=${delRows?.length || 0}`);
    }

    // --- S07: User B cannot read User A profile in public.users ---
    {
      const { data: userRows } = await clientB.from('users').select('user_id, email').eq('user_id', userA.id);
      const ok = !userRows || userRows.length === 0;
      record('S07', 'DB RLS (Privacy)', 'User B cannot read User A profile row', ok, `rows_visible=${userRows?.length || 0}`);
    }

    // --- S08: User B cannot insert template spoofing user_id = User A ---
    {
      const { error } = await clientB.from('templates').insert({
        user_id: userA.id,
        name: 'Spoofed Owner',
        design_data: { layers: [] },
        is_shared: false
      });
      record('S08', 'DB RLS (Spoofing)', 'User B blocked from inserting template as User A', Boolean(error), error ? error.message : 'ALLOWED (VULNERABLE)');
    }

    // --- S09: User A cannot forge is_system_asset = true on stickers ---
    {
      const { data: forged, error } = await clientA
        .from('stickers')
        .insert({
          user_id: userA.id,
          name: 'Forged System Sticker',
          image_url: 'https://example.com/forged.png',
          is_system_asset: true
        })
        .select('sticker_id');
      if (forged?.[0]?.sticker_id) cleanup.stickersA.push(forged[0].sticker_id);
      record('S09', 'DB RLS (Privilege Escalation)', 'User blocked from forging is_system_asset=true on stickers', Boolean(error), error ? error.message : 'ALLOWED (VULNERABLE)');
    }

    // --- S10: User B cannot read or delete User A personal sticker ---
    {
      const { data: readStk } = await clientB.from('stickers').select('sticker_id').eq('sticker_id', stkA.sticker_id);
      const { data: delStk, error: delErr } = await clientB.from('stickers').delete().eq('sticker_id', stkA.sticker_id).select('sticker_id');
      const ok = (!readStk || readStk.length === 0) && (Boolean(delErr) || !delStk || delStk.length === 0);
      record('S10', 'DB RLS (Cross-Account)', 'User B cannot read or delete User A personal sticker', ok, `read=${readStk?.length || 0}, del=${delStk?.length || 0}`);
    }

    // --- S11: User B cannot upload into User A folder in frames or stickers bucket ---
    {
      const spoofFramePath = `template-covers/${userA.id}/spoof_${Date.now()}.png`;
      const { error: fErr } = await clientB.storage.from('frames').upload(spoofFramePath, TINY_PNG, { contentType: 'image/png' });
      if (!fErr) cleanup.frameFilesB.push(spoofFramePath);

      const spoofStkPath = `stickers/${userA.id}/spoof_${Date.now()}.png`;
      const { error: sErr } = await clientB.storage.from('stickers').upload(spoofStkPath, TINY_PNG, { contentType: 'image/png' });
      if (!sErr) cleanup.stickerFilesB.push(spoofStkPath);

      const ok = Boolean(fErr) && Boolean(sErr);
      record(
        'S11',
        'Storage RLS (Path Isolation)',
        'User B blocked from uploading into User A storage folder',
        ok,
        `frames=${fErr ? 'blocked' : 'ALLOWED (VULNERABLE)'}, stickers=${sErr ? 'blocked' : 'ALLOWED (VULNERABLE)'}`
      );
    }

    // --- S12: User B cannot delete User A object in frames bucket ---
    {
      const { data: removed, error } = await clientB.storage.from('frames').remove([framePathA]);
      // Verify file still exists via download
      const { error: stillThereErr } = await clientA.storage.from('frames').download(framePathA);
      const ok = !stillThereErr && (Boolean(error) || !removed || removed.length === 0);
      record(
        'S12',
        'Storage RLS (Cross-Account Delete)',
        'User B blocked from deleting User A file in frames bucket',
        ok,
        stillThereErr ? 'DELETED BY USER B (VULNERABLE!)' : `protected (removed=${removed?.length || 0})`
      );
    }

    // --- S13: User B cannot delete User A object in stickers bucket ---
    {
      const { data: removed, error } = await clientB.storage.from('stickers').remove([stickerPathA]);
      const { error: stillThereErr } = await clientA.storage.from('stickers').download(stickerPathA);
      const ok = !stillThereErr && (Boolean(error) || !removed || removed.length === 0);
      record(
        'S13',
        'Storage RLS (Cross-Account Delete)',
        'User B blocked from deleting User A file in stickers bucket',
        ok,
        stillThereErr ? 'DELETED BY USER B (VULNERABLE!)' : `protected (removed=${removed?.length || 0})`
      );
    }

    // --- S14: User A CAN update & delete own template and own storage files ---
    {
      const { data: updOwn, error: updErr } = await clientA
        .from('templates')
        .update({ name: 'SecTest Updated By Owner' })
        .eq('template_id', tplPriv.template_id)
        .select('template_id, name');
      const { data: delOwnTpl, error: delTplErr } = await clientA
        .from('templates')
        .delete()
        .eq('template_id', tplPriv.template_id)
        .select('template_id');
      if (delOwnTpl?.length === 1) {
        cleanup.templatesA = cleanup.templatesA.filter(id => id !== tplPriv.template_id);
      }
      const { data: delOwnFrame, error: delFrameErr } = await clientA.storage.from('frames').remove([framePathA]);
      if (!delFrameErr && delOwnFrame?.length === 1) {
        cleanup.frameFilesA = cleanup.frameFilesA.filter(p => p !== framePathA);
      }
      const { data: delOwnStk, error: delStkErr } = await clientA.storage.from('stickers').remove([stickerPathA]);
      if (!delStkErr && delOwnStk?.length === 1) {
        cleanup.stickerFilesA = cleanup.stickerFilesA.filter(p => p !== stickerPathA);
      }
      const ok = !updErr && updOwn?.length === 1 && !delTplErr && delOwnTpl?.length === 1 && !delFrameErr && delOwnFrame?.length === 1 && !delStkErr && delOwnStk?.length === 1;
      record(
        'S14',
        'Owner Lifecycle (CRUD)',
        'User A can update & delete own DB records and storage files',
        ok,
        `upd=${updOwn?.length || 0}, delTpl=${delOwnTpl?.length || 0}, delFrame=${delOwnFrame?.length || 0}, delSticker=${delOwnStk?.length || 0}`
      );
    }
  } finally {
    // Cleanup remaining fixtures
    for (const id of cleanup.templatesA) {
      await clientA.from('templates').delete().eq('template_id', id);
    }
    for (const id of cleanup.stickersA) {
      await clientA.from('stickers').delete().eq('sticker_id', id);
    }
    if (cleanup.frameFilesA.length) await clientA.storage.from('frames').remove(cleanup.frameFilesA);
    if (cleanup.stickerFilesA.length) await clientA.storage.from('stickers').remove(cleanup.stickerFilesA);
    if (cleanup.frameFilesB.length) await clientB.storage.from('frames').remove(cleanup.frameFilesB);
    if (cleanup.stickerFilesB.length) await clientB.storage.from('stickers').remove(cleanup.stickerFilesB);
  }

  const passed = results.filter(r => r.passed).length;
  console.log(`\nSummary: ${passed}/${results.length} security tests passed.`);

  const outIdx = process.argv.indexOf('--out');
  if (outIdx !== -1 && process.argv[outIdx + 1]) {
    fs.writeFileSync(
      process.argv[outIdx + 1],
      JSON.stringify({ timestamp: new Date().toISOString(), passed, total: results.length, results }, null, 2),
      'utf8'
    );
  }

  if (passed !== results.length) process.exit(1);
}

run().catch(err => {
  console.error('Security verification script failed:', err.message);
  process.exit(1);
});
