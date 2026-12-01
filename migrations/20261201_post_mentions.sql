BEGIN;
-- Bind mentions to immutable user IDs, even when a handle is changed or reused.
CREATE TABLE IF NOT EXISTS public.post_mentions (
  post_id integer NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  user_id integer NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  username varchar(30) NOT NULL,
  field varchar(10) NOT NULL CHECK (field IN ('title', 'content')),
  start_index integer NOT NULL CHECK (start_index >= 0),
  end_index integer NOT NULL CHECK (end_index > start_index),
  PRIMARY KEY (post_id, field, start_index)
);
CREATE INDEX IF NOT EXISTS post_mentions_user ON public.post_mentions(user_id, post_id);
COMMIT;
