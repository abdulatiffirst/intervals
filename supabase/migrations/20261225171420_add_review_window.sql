-- Daily window for automatically scheduled reviews.
-- Existing review times, FSRS state and review history are intentionally preserved.
alter table intervals.settings
  add column review_window_start text not null default '09:00'
    check (review_window_start ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  add column review_window_end text not null default '21:00'
    check (review_window_end ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');

alter table intervals.settings add constraint review_window_order
  check (review_window_start < review_window_end);
