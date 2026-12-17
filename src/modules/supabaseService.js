/**
 * Supabase Service Module (SnapFrame)
 * Handles User Auth, Template CRUD & Sharing, and Sticker Storage using @supabase/supabase-js.
 */

import { createClient } from '@supabase/supabase-js';

const env = (typeof import.meta !== 'undefined' && import.meta.env) ? import.meta.env : {};
const supabaseUrl = env.VITE_SUPABASE_URL || '';
const supabaseAnonKey = env.VITE_SUPABASE_ANON_KEY || '';

const ALLOWED_TEMPLATE_FOLDERS = new Set(['frames', 'template-frames', 'template-covers']);

export const isSupabaseConfigured = Boolean(
  supabaseUrl &&
  supabaseAnonKey &&
  supabaseUrl !== 'https://your-project-ref.supabase.co' &&
  !supabaseUrl.includes('your-project-ref')
);

export const supabase = createClient(
  supabaseUrl || 'https://placeholder.supabase.co',
  supabaseAnonKey || 'placeholder-key'
);

/**
 * Normalizes Supabase API Errors (e.g. missing table schema errors)
 */
function handleSupabaseError(error, defaultMsg) {
  if (!error) return;
  const msg = error.message || '';
  if (msg.includes('Could not find the table') || msg.includes('schema cache')) {
    return new Error("⚠️ ยังไม่ได้สร้างตารางในฐานข้อมูล Supabase (โปรดนำโค้ดจากไฟล์ supabase_schema.sql ไปรันใน Supabase SQL Editor)");
  }
  return new Error(`${defaultMsg}: ${msg}`);
}

export class SupabaseService {
  constructor(client = supabase, configured = isSupabaseConfigured) {
    this.client = client;
    this.configured = configured;
  }

  /**
   * --- Authentication Methods ---
   */
  async signUp(email, password) {
    if (!this.configured) {
      throw new Error('กรุณาตั้งค่า VITE_SUPABASE_URL และ VITE_SUPABASE_ANON_KEY ใน .env ก่อนใช้งาน');
    }

    const { data, error } = await this.client.auth.signUp({
      email,
      password
    });

    if (error) throw new Error(error.message);

    // Sync profile to public.users table
    if (data.user) {
      try {
        await this.client.from('users').upsert({
          user_id: data.user.id,
          email: data.user.email,
          created_at: new Date().toISOString()
        }, { onConflict: 'user_id' });
      } catch (_) {}
    }

    return data.user;
  }

  async signIn(email, password) {
    if (!this.configured) {
      throw new Error('กรุณาตั้งค่า VITE_SUPABASE_URL และ VITE_SUPABASE_ANON_KEY ใน .env ก่อนใช้งาน');
    }

    const { data, error } = await this.client.auth.signInWithPassword({
      email,
      password
    });

    if (error) throw new Error(error.message);

    if (data.user) {
      try {
        await this.client.from('users').upsert({
          user_id: data.user.id,
          email: data.user.email
        }, { onConflict: 'user_id' });
      } catch (_) {}
    }

    return data.user;
  }

  async signOut() {
    if (!this.configured) return;
    const { error } = await this.client.auth.signOut();
    if (error) throw new Error(error.message);
  }

  async getCurrentUser() {
    if (!this.configured) return null;
    try {
      const { data: { user } } = await this.client.auth.getUser();
      return user;
    } catch (_) {
      return null;
    }
  }

  onAuthStateChange(callback) {
    if (!this.configured) return { unsubscribe: () => {} };
    try {
      const { data: { subscription } } = this.client.auth.onAuthStateChange((event, session) => {
        callback(session?.user || null, event);
      });
      return subscription;
    } catch (_) {
      return { unsubscribe: () => {} };
    }
  }

  /**
   * Ensures a row exists in public.users for the current auth user.
   * This is required because templates.user_id FK references public.users(user_id).
   * If the row is missing (e.g. signup trigger not configured), this upserts it.
   */
  async ensureUserRecord(user) {
    if (!user) return;
    try {
      const { error } = await this.client
        .from('users')
        .upsert(
          { user_id: user.id, email: user.email, created_at: new Date().toISOString() },
          { onConflict: 'user_id', ignoreDuplicates: true }
        );
      if (error) {
        console.warn('ensureUserRecord upsert warning:', error.message);
      }
    } catch (e) {
      console.warn('ensureUserRecord failed silently:', e.message);
    }
  }

  /**
   * --- Template CRUD Methods ---
   */

  async saveTemplate({ name, designData, coverImageUrl = null, isShared = false }) {
    const user = await this.getCurrentUser();
    if (!user) {
      throw new Error('กรุณาเข้าสู่ระบบเพื่อบันทึกและแชร์เทมเพลต');
    }

    if (!name || !name.trim()) {
      throw new Error('กรุณาระบุชื่อเทมเพลต');
    }

    // Guarantee user row exists in public.users before FK-constrained insert
    await this.ensureUserRecord(user);

    const cleanedDesignData = {
      ...designData,
      layers: (designData.layers || []).map(layer => {
        if (layer.type === 'base') {
          return {
            id: layer.id,
            type: 'base',
            x: layer.x,
            y: layer.y,
            width: layer.width,
            height: layer.height,
            scale: layer.scale,
            rotation: layer.rotation
          };
        }
        return layer;
      })
    };

    const { data, error } = await this.client
      .from('templates')
      .insert({
        user_id: user.id,
        name: name.trim(),
        design_data: cleanedDesignData,
        cover_image_url: coverImageUrl,
        is_shared: Boolean(isShared),
        created_at: new Date().toISOString()
      })
      .select()
      .single();

    if (error) {
      throw handleSupabaseError(error, 'ไม่สามารถบันทึกเทมเพลตได้');
    }
    return data;
  }

  async getMyTemplates() {
    const user = await this.getCurrentUser();
    if (!user) return [];

    const { data, error } = await this.client
      .from('templates')
      .select('*')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false });

    if (error) {
      throw handleSupabaseError(error, 'ไม่สามารถดึงข้อมูลเทมเพลตของคุณได้');
    }
    return data || [];
  }

  async getSharedTemplates() {
    if (!this.configured) return [];

    const { data, error } = await this.client
      .from('templates')
      .select('*')
      .eq('is_shared', true)
      .order('created_at', { ascending: false });

    if (error) {
      throw handleSupabaseError(error, 'ไม่สามารถดึงเทมเพลตสาธารณะได้');
    }
    return data || [];
  }

  async updateTemplate(templateId, updates = {}) {
    const user = await this.getCurrentUser();
    if (!user) throw new Error('กรุณาเข้าสู่ระบบก่อน');
    if (!templateId) throw new Error('ไม่พบรหัสเทมเพลต');

    const payload = {};
    if (typeof updates.name === 'string') {
      const trimmed = updates.name.trim();
      if (!trimmed) throw new Error('กรุณาระบุชื่อเทมเพลต');
      payload.name = trimmed;
    }
    if (typeof updates.isShared === 'boolean') {
      payload.is_shared = updates.isShared;
    }
    if (Object.keys(payload).length === 0) {
      throw new Error('ไม่มีข้อมูลที่ต้องการแก้ไข');
    }

    const { data, error } = await this.client
      .from('templates')
      .update(payload)
      .eq('template_id', templateId)
      .eq('user_id', user.id)
      .select();

    if (error) {
      throw handleSupabaseError(error, 'ไม่สามารถแก้ไขเทมเพลตได้');
    }
    if (!Array.isArray(data) || data.length === 0) {
      throw new Error('ไม่พบเทมเพลตหรือคุณไม่มีสิทธิ์แก้ไขเทมเพลตนี้');
    }
    return data[0];
  }

  async uploadTemplateImage(blob, folder = 'template-frames') {
    const user = await this.getCurrentUser();
    if (!user || !blob) return null;
    if (!ALLOWED_TEMPLATE_FOLDERS.has(folder)) {
      throw new Error('โฟลเดอร์ปลายทางไม่ถูกต้อง');
    }

    const filePath = `${folder}/${user.id}/${Date.now()}_${Math.random().toString(36).substring(2, 6)}.png`;
    const { error: uploadError } = await this.client
      .storage
      .from('frames')
      .upload(filePath, blob, {
        contentType: 'image/png',
        cacheControl: '3600',
        upsert: false
      });

    if (uploadError) {
      throw handleSupabaseError(uploadError, 'อัปโหลดรูปภาพเทมเพลตขัดข้อง');
    }

    const { data: { publicUrl } } = this.client
      .storage
      .from('frames')
      .getPublicUrl(filePath);

    return publicUrl || null;
  }

  async deleteTemplate(templateId) {
    const user = await this.getCurrentUser();
    if (!user) throw new Error('กรุณาเข้าสู่ระบบก่อน');
    if (!templateId) throw new Error('ไม่พบรหัสเทมเพลต');

    const { data: deletedRows, error } = await this.client
      .from('templates')
      .delete()
      .eq('template_id', templateId)
      .eq('user_id', user.id)
      .select('template_id, cover_image_url, design_data');

    if (error) {
      throw handleSupabaseError(error, 'ไม่สามารถลบเทมเพลตได้');
    }
    if (!Array.isArray(deletedRows) || deletedRows.length === 0) {
      throw new Error('ไม่พบเทมเพลตหรือคุณไม่มีสิทธิ์ลบเทมเพลตนี้');
    }

    const deleted = deletedRows[0];
    await removeStorageObject(this.client, 'frames', deleted?.cover_image_url);
    const frameSrc = deleted?.design_data?.capture?.frame?.src;
    await removeStorageObject(this.client, 'frames', frameSrc);
  }

  /**
   * --- Sticker Storage Methods ---
   */
  async uploadSticker(file, name) {
    const user = await this.getCurrentUser();
    if (!user) {
      throw new Error('กรุณาเข้าสู่ระบบก่อนอัปโหลดสติกเกอร์ส่วนตัว');
    }

    const fileExt = file.type?.split('/')[1] || file.name?.split('.').pop() || 'png';
    const filePath = `stickers/${user.id}/${Date.now()}_${Math.random().toString(36).substring(2, 6)}.${fileExt}`;

    const { error: uploadError } = await this.client
      .storage
      .from('stickers')
      .upload(filePath, file, {
        contentType: file.type || 'image/png',
        cacheControl: '3600',
        upsert: false
      });

    if (uploadError) {
      throw handleSupabaseError(uploadError, 'อัปโหลดไฟล์สติกเกอร์ขัดข้อง');
    }

    const { data: { publicUrl } } = this.client
      .storage
      .from('stickers')
      .getPublicUrl(filePath);

    const { data, error: dbError } = await this.client
      .from('stickers')
      .insert({
        user_id: user.id,
        name: name || file.name || 'สติกเกอร์ส่วนตัว',
        image_url: publicUrl,
        is_system_asset: false,
        created_at: new Date().toISOString()
      })
      .select()
      .single();

    if (dbError) {
      throw handleSupabaseError(dbError, 'บันทึกข้อมูลสติกเกอร์ขัดข้อง');
    }
    return data;
  }

  async getStickers() {
    if (!this.configured) return [];

    const { data, error } = await this.client
      .from('stickers')
      .select('*')
      .order('created_at', { ascending: false });

    if (error) {
      throw handleSupabaseError(error, 'ดึงข้อมูลสติกเกอร์ขัดข้อง');
    }
    return data || [];
  }

  async deleteSticker(stickerId) {
    const user = await this.getCurrentUser();
    if (!user) throw new Error('กรุณาเข้าสู่ระบบก่อน');
    if (!stickerId) throw new Error('ไม่พบรหัสสติกเกอร์');

    const { data: deletedRows, error } = await this.client
      .from('stickers')
      .delete()
      .eq('sticker_id', stickerId)
      .eq('user_id', user.id)
      .select('sticker_id, image_url');

    if (error) {
      throw handleSupabaseError(error, 'ไม่สามารถลบสติกเกอร์ได้');
    }
    if (!Array.isArray(deletedRows) || deletedRows.length === 0) {
      throw new Error('ไม่พบสติกเกอร์หรือคุณไม่มีสิทธิ์ลบสติกเกอร์นี้');
    }

    await removeStorageObject(this.client, 'stickers', deletedRows[0]?.image_url);
  }
}

/**
 * ลบไฟล์ใน storage จาก public URL — ถ้าไม่มี policy DELETE ก็แค่ข้ามไป
 * (แถวใน DB ถูกลบไปแล้ว ไฟล์ที่เหลือเป็นแค่ขยะ ไม่ควรทำให้ UI ค้าง)
 */
async function removeStorageObject(client, bucket, publicUrl) {
  if (!publicUrl || typeof publicUrl !== 'string') return;
  const marker = `/storage/v1/object/public/${bucket}/`;
  const at = publicUrl.indexOf(marker);
  if (at === -1) return;

  const path = decodeURIComponent(publicUrl.slice(at + marker.length));
  try {
    await client.storage.from(bucket).remove([path]);
  } catch (err) {
    console.warn(`ลบไฟล์ใน bucket ${bucket} ไม่สำเร็จ:`, err.message);
  }
}

export const supabaseService = new SupabaseService();
