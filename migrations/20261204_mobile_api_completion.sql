BEGIN;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS phone text;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS birth_date date;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS experience_role text;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS experience_organization text;
ALTER TABLE public.comments ADD COLUMN IF NOT EXISTS updated_at timestamptz;
ALTER TABLE public.comments ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
CREATE TABLE IF NOT EXISTS public.user_follows (
 follower_id integer NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
 followed_id integer NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
 created_at timestamptz NOT NULL DEFAULT NOW(),
 PRIMARY KEY(follower_id,followed_id), CHECK(follower_id<>followed_id)
);
CREATE INDEX IF NOT EXISTS user_follows_target ON public.user_follows(followed_id,created_at DESC,follower_id);
CREATE TABLE IF NOT EXISTS public.saved_posts (
 user_id integer NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
 post_id integer NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
 saved_at timestamptz NOT NULL DEFAULT NOW(), PRIMARY KEY(user_id,post_id)
);
CREATE INDEX IF NOT EXISTS saved_posts_recent ON public.saved_posts(user_id,saved_at DESC,post_id);
CREATE TABLE IF NOT EXISTS public.scholarship_comments (
 id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 scholarship_id integer NOT NULL REFERENCES public.scholarships(id) ON DELETE CASCADE,
 user_id integer NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
 content text NOT NULL CHECK(length(btrim(content)) BETWEEN 1 AND 3000),
 created_at timestamptz NOT NULL DEFAULT NOW(), updated_at timestamptz
);
CREATE INDEX IF NOT EXISTS scholarship_comments_recent ON public.scholarship_comments(scholarship_id,id);
COMMIT;
