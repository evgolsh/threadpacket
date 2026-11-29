-- Page views per UTC hour, kept 30 days, so a visit can be matched to the post or reply that brought it. The same
-- counts as page_views with the hour added: no row per visit, and no cookie, IP address or identifier.
CREATE TABLE IF NOT EXISTS page_view_hours (
  day     TEXT NOT NULL,
  hour    INTEGER NOT NULL,
  path    TEXT NOT NULL,
  source  TEXT NOT NULL,
  country TEXT NOT NULL,
  n       INTEGER NOT NULL,
  PRIMARY KEY (day, hour, path, source, country)
);
