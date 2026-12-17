import test from 'node:test';
import assert from 'node:assert/strict';
import { SupabaseService } from './supabaseService.js';

function createMockSupabase({ user = null, tables = {}, storage = {} } = {}) {
  const db = {
    users: [...(tables.users || [])],
    templates: [...(tables.templates || [])],
    stickers: [...(tables.stickers || [])],
    frames: [...(tables.frames || [])]
  };
  const removedPaths = [];
  const uploadedPaths = [];

  const makeQuery = (tableName) => {
    const state = {
      action: 'select',
      filters: [],
      payload: null,
      returning: false,
      singleRow: false
    };

    const execute = () => {
      const rows = db[tableName] || [];
      const matches = (row) => state.filters.every(([k, v]) => row[k] === v);

      if (state.action === 'select') {
        const result = rows.filter(matches);
        return { data: state.singleRow ? (result[0] || null) : result, error: null };
      }

      if (state.action === 'insert') {
        const next = { ...state.payload };
        if (tableName === 'templates' && !next.template_id) next.template_id = `tpl-${rows.length + 1}`;
        if (tableName === 'stickers' && !next.sticker_id) next.sticker_id = `stk-${rows.length + 1}`;
        rows.push(next);
        return { data: state.singleRow ? next : [next], error: null };
      }

      if (state.action === 'upsert') {
        const idx = rows.findIndex(r => r.user_id === state.payload.user_id);
        if (idx === -1) rows.push({ ...state.payload });
        else rows[idx] = { ...rows[idx], ...state.payload };
        return { data: [state.payload], error: null };
      }

      if (state.action === 'update') {
        const updated = [];
        for (let i = 0; i < rows.length; i++) {
          if (matches(rows[i])) {
            rows[i] = { ...rows[i], ...state.payload };
            updated.push(rows[i]);
          }
        }
        return { data: state.returning ? updated : null, error: null };
      }

      if (state.action === 'delete') {
        const kept = [];
        const deleted = [];
        for (const row of rows) {
          if (matches(row)) deleted.push(row);
          else kept.push(row);
        }
        db[tableName] = kept;
        return { data: state.returning ? deleted : null, error: null };
      }

      return { data: null, error: null };
    };

    const builder = {
      select() { state.returning = true; return builder; },
      insert(payload) { state.action = 'insert'; state.payload = payload; return builder; },
      upsert(payload) { state.action = 'upsert'; state.payload = payload; return builder; },
      update(payload) { state.action = 'update'; state.payload = payload; return builder; },
      delete() { state.action = 'delete'; return builder; },
      eq(col, val) { state.filters.push([col, val]); return builder; },
      order() { return builder; },
      single() { state.singleRow = true; return Promise.resolve(execute()); },
      then(resolve, reject) { return Promise.resolve(execute()).then(resolve, reject); }
    };
    return builder;
  };

  const client = {
    auth: {
      async getUser() {
        return { data: { user } };
      }
    },
    from(tableName) {
      return makeQuery(tableName);
    },
    storage: {
      from(bucket) {
        return {
          async upload(path) {
            uploadedPaths.push({ bucket, path });
            return { error: storage.uploadError || null };
          },
          getPublicUrl(path) {
            return { data: { publicUrl: `https://example.supabase.co/storage/v1/object/public/${bucket}/${path}` } };
          },
          async remove(paths) {
            removedPaths.push({ bucket, paths });
            return { error: null };
          }
        };
      }
    }
  };

  return { client, db, removedPaths, uploadedPaths };
}

test('unauthenticated users are blocked from saving, updating, and deleting templates or stickers', async () => {
  const { client } = createMockSupabase({ user: null });
  const service = new SupabaseService(client, true);

  await assert.rejects(() => service.saveTemplate({ name: 'Event', designData: { layers: [] } }), /เข้าสู่ระบบ/);
  await assert.rejects(() => service.updateTemplate('tpl-1', { name: 'Hacked' }), /เข้าสู่ระบบ/);
  await assert.rejects(() => service.deleteTemplate('tpl-1'), /เข้าสู่ระบบ/);
  await assert.rejects(() => service.deleteSticker('stk-1'), /เข้าสู่ระบบ/);
});

test('user B cannot update or delete user A templates or stickers', async () => {
  const { client, db, removedPaths } = createMockSupabase({
    user: { id: 'user-b', email: 'b@example.com' },
    tables: {
      templates: [
        {
          template_id: 'tpl-a1',
          user_id: 'user-a',
          name: 'User A Public Template',
          is_shared: true,
          cover_image_url: 'https://example.supabase.co/storage/v1/object/public/frames/template-covers/user-a/c1.png',
          design_data: { layers: [] }
        }
      ],
      stickers: [
        {
          sticker_id: 'stk-a1',
          user_id: 'user-a',
          name: 'User A Sticker',
          image_url: 'https://example.supabase.co/storage/v1/object/public/stickers/stickers/user-a/s1.png',
          is_system_asset: false
        }
      ]
    }
  });
  const service = new SupabaseService(client, true);

  await assert.rejects(() => service.updateTemplate('tpl-a1', { name: 'Hijacked' }), /ไม่มีสิทธิ์/);
  await assert.rejects(() => service.deleteTemplate('tpl-a1'), /ไม่มีสิทธิ์/);
  await assert.rejects(() => service.deleteSticker('stk-a1'), /ไม่มีสิทธิ์/);

  // Data and storage must remain completely intact
  assert.equal(db.templates.length, 1);
  assert.equal(db.templates[0].name, 'User A Public Template');
  assert.equal(db.stickers.length, 1);
  assert.equal(removedPaths.length, 0);
});

test('owner can update and delete own template and cleans up linked storage files', async () => {
  const { client, db, removedPaths } = createMockSupabase({
    user: { id: 'user-a', email: 'a@example.com' },
    tables: {
      templates: [
        {
          template_id: 'tpl-a1',
          user_id: 'user-a',
          name: 'Original Name',
          is_shared: false,
          cover_image_url: 'https://example.supabase.co/storage/v1/object/public/frames/template-covers/user-a/c1.png',
          design_data: {
            capture: {
              frame: {
                src: 'https://example.supabase.co/storage/v1/object/public/frames/template-frames/user-a/f1.png'
              }
            }
          }
        }
      ]
    }
  });
  const service = new SupabaseService(client, true);

  const updated = await service.updateTemplate('tpl-a1', { name: 'Updated Name', isShared: true });
  assert.equal(updated.name, 'Updated Name');
  assert.equal(updated.is_shared, true);

  await service.deleteTemplate('tpl-a1');
  assert.equal(db.templates.length, 0);
  assert.deepEqual(removedPaths, [
    { bucket: 'frames', paths: ['template-covers/user-a/c1.png'] },
    { bucket: 'frames', paths: ['template-frames/user-a/f1.png'] }
  ]);
});

test('uploadTemplateImage rejects disallowed folder traversal paths and scopes path to user.id', async () => {
  const { client, uploadedPaths } = createMockSupabase({
    user: { id: 'user-a', email: 'a@example.com' }
  });
  const service = new SupabaseService(client, true);
  const dummyBlob = new Blob(['png'], { type: 'image/png' });

  await assert.rejects(() => service.uploadTemplateImage(dummyBlob, '../other-user'), /โฟลเดอร์/);

  const url = await service.uploadTemplateImage(dummyBlob, 'template-covers');
  assert.match(url, /\/frames\/template-covers\/user-a\//);
  assert.equal(uploadedPaths.length, 1);
  assert.match(uploadedPaths[0].path, /^template-covers\/user-a\/.+\.png$/);
});
