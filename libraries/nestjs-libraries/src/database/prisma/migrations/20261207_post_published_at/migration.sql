-- When the platform accepted a post. publishDate is when it was due; the
-- difference is how late it went out. Empty for posts published before this.
ALTER TABLE "Post" ADD COLUMN "publishedAt" TIMESTAMP(3);
