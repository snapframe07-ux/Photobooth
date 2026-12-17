-- ========================================================
-- SnapFrame Security Hardening (Database RLS & Storage Ownership)
-- Run this script in Supabase SQL Editor to enforce owner-only
-- access control across tables and storage buckets.
-- ========================================================

-- 1. Ensure frames table exists (if supabase_frames.sql was not executed yet) and enable RLS on all tables
CREATE TABLE IF NOT EXISTS public.frames (
  frame_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES public.users(user_id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  image_url TEXT NOT NULL,
  is_system_asset BOOLEAN DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stickers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.frames ENABLE ROW LEVEL SECURITY;

-- ========================================================
-- 2. USERS TABLE POLICIES
-- ========================================================
DROP POLICY IF EXISTS "Users can view their own profile" ON public.users;
CREATE POLICY "Users can view their own profile"
  ON public.users FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert their profile on signup" ON public.users;
CREATE POLICY "Users can insert their profile on signup"
  ON public.users FOR INSERT
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can update own profile" ON public.users;
CREATE POLICY "Users can update own profile"
  ON public.users FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- ========================================================
-- 3. TEMPLATES TABLE POLICIES
-- ========================================================
DROP POLICY IF EXISTS "Users can read own or shared templates" ON public.templates;
CREATE POLICY "Users can read own or shared templates"
  ON public.templates FOR SELECT
  USING (auth.uid() = user_id OR is_shared = true);

DROP POLICY IF EXISTS "Users can insert own templates" ON public.templates;
CREATE POLICY "Users can insert own templates"
  ON public.templates FOR INSERT
  WITH CHECK (auth.uid() = user_id);

-- Enforce both USING and WITH CHECK so user_id cannot be reassigned to another user
DROP POLICY IF EXISTS "Users can update own templates" ON public.templates;
CREATE POLICY "Users can update own templates"
  ON public.templates FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete own templates" ON public.templates;
CREATE POLICY "Users can delete own templates"
  ON public.templates FOR DELETE
  USING (auth.uid() = user_id);

-- ========================================================
-- 4. STICKERS TABLE POLICIES
-- ========================================================
DROP POLICY IF EXISTS "Users can view system assets and own stickers" ON public.stickers;
CREATE POLICY "Users can view system assets and own stickers"
  ON public.stickers FOR SELECT
  USING (is_system_asset = true OR auth.uid() = user_id);

-- Prevent authenticated users from forging is_system_asset = true
DROP POLICY IF EXISTS "Users can upload own stickers" ON public.stickers;
CREATE POLICY "Users can upload own stickers"
  ON public.stickers FOR INSERT
  WITH CHECK (
    auth.uid() = user_id
    AND COALESCE(is_system_asset, false) = false
  );

DROP POLICY IF EXISTS "Users can update own stickers" ON public.stickers;
CREATE POLICY "Users can update own stickers"
  ON public.stickers FOR UPDATE
  USING (
    auth.uid() = user_id
    AND COALESCE(is_system_asset, false) = false
  )
  WITH CHECK (
    auth.uid() = user_id
    AND COALESCE(is_system_asset, false) = false
  );

DROP POLICY IF EXISTS "Users can delete own stickers" ON public.stickers;
CREATE POLICY "Users can delete own stickers"
  ON public.stickers FOR DELETE
  USING (
    auth.uid() = user_id
    AND COALESCE(is_system_asset, false) = false
  );

-- ========================================================
-- 5. FRAMES TABLE POLICIES
-- ========================================================
DROP POLICY IF EXISTS "Users can view system assets and own frames" ON public.frames;
CREATE POLICY "Users can view system assets and own frames"
  ON public.frames FOR SELECT
  USING (is_system_asset = true OR auth.uid() = user_id);

-- Prevent authenticated users from forging is_system_asset = true
DROP POLICY IF EXISTS "Users can upload own frames" ON public.frames;
CREATE POLICY "Users can upload own frames"
  ON public.frames FOR INSERT
  WITH CHECK (
    auth.uid() = user_id
    AND COALESCE(is_system_asset, false) = false
  );

DROP POLICY IF EXISTS "Users can update own frames" ON public.frames;
CREATE POLICY "Users can update own frames"
  ON public.frames FOR UPDATE
  USING (
    auth.uid() = user_id
    AND COALESCE(is_system_asset, false) = false
  )
  WITH CHECK (
    auth.uid() = user_id
    AND COALESCE(is_system_asset, false) = false
  );

DROP POLICY IF EXISTS "Users can delete own frames" ON public.frames;
CREATE POLICY "Users can delete own frames"
  ON public.frames FOR DELETE
  USING (
    auth.uid() = user_id
    AND COALESCE(is_system_asset, false) = false
  );

-- ========================================================
-- 6. STORAGE BUCKET POLICIES (Owner-Scoped Path + Owner Check)
-- Path convention:
--   frames bucket   : <folder>/<user_id>/<filename>
--                     where <folder> IN ('frames', 'template-frames', 'template-covers')
--   stickers bucket : stickers/<user_id>/<filename>
-- ========================================================

-- --- FRAMES BUCKET ---
DROP POLICY IF EXISTS "Public frame image access" ON storage.objects;
CREATE POLICY "Public frame image access"
  ON storage.objects FOR SELECT
  USING (bucket_id = 'frames');

DROP POLICY IF EXISTS "Authenticated user frame upload" ON storage.objects;
DROP POLICY IF EXISTS "Users can upload own frame objects" ON storage.objects;
CREATE POLICY "Users can upload own frame objects"
  ON storage.objects FOR INSERT
  WITH CHECK (
    bucket_id = 'frames'
    AND auth.role() = 'authenticated'
    AND (storage.foldername(name))[1] IN ('frames', 'template-frames', 'template-covers')
    AND (storage.foldername(name))[2] = auth.uid()::text
  );

DROP POLICY IF EXISTS "Users can update own frame objects" ON storage.objects;
CREATE POLICY "Users can update own frame objects"
  ON storage.objects FOR UPDATE
  USING (
    bucket_id = 'frames'
    AND auth.role() = 'authenticated'
    AND owner = auth.uid()
    AND (storage.foldername(name))[2] = auth.uid()::text
  )
  WITH CHECK (
    bucket_id = 'frames'
    AND auth.role() = 'authenticated'
    AND owner = auth.uid()
    AND (storage.foldername(name))[1] IN ('frames', 'template-frames', 'template-covers')
    AND (storage.foldername(name))[2] = auth.uid()::text
  );

DROP POLICY IF EXISTS "Authenticated user frame delete" ON storage.objects;
DROP POLICY IF EXISTS "Users can delete own frame objects" ON storage.objects;
CREATE POLICY "Users can delete own frame objects"
  ON storage.objects FOR DELETE
  USING (
    bucket_id = 'frames'
    AND auth.role() = 'authenticated'
    AND owner = auth.uid()
    AND (storage.foldername(name))[2] = auth.uid()::text
  );

-- --- STICKERS BUCKET ---
DROP POLICY IF EXISTS "Public sticker image access" ON storage.objects;
CREATE POLICY "Public sticker image access"
  ON storage.objects FOR SELECT
  USING (bucket_id = 'stickers');

DROP POLICY IF EXISTS "Authenticated user sticker upload" ON storage.objects;
DROP POLICY IF EXISTS "Users can upload own sticker objects" ON storage.objects;
CREATE POLICY "Users can upload own sticker objects"
  ON storage.objects FOR INSERT
  WITH CHECK (
    bucket_id = 'stickers'
    AND auth.role() = 'authenticated'
    AND (storage.foldername(name))[1] = 'stickers'
    AND (storage.foldername(name))[2] = auth.uid()::text
  );

DROP POLICY IF EXISTS "Users can update own sticker objects" ON storage.objects;
CREATE POLICY "Users can update own sticker objects"
  ON storage.objects FOR UPDATE
  USING (
    bucket_id = 'stickers'
    AND auth.role() = 'authenticated'
    AND owner = auth.uid()
    AND (storage.foldername(name))[2] = auth.uid()::text
  )
  WITH CHECK (
    bucket_id = 'stickers'
    AND auth.role() = 'authenticated'
    AND owner = auth.uid()
    AND (storage.foldername(name))[1] = 'stickers'
    AND (storage.foldername(name))[2] = auth.uid()::text
  );

DROP POLICY IF EXISTS "Authenticated user sticker delete" ON storage.objects;
DROP POLICY IF EXISTS "Users can delete own sticker objects" ON storage.objects;
CREATE POLICY "Users can delete own sticker objects"
  ON storage.objects FOR DELETE
  USING (
    bucket_id = 'stickers'
    AND auth.role() = 'authenticated'
    AND owner = auth.uid()
    AND (storage.foldername(name))[2] = auth.uid()::text
  );
