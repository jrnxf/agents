-- Up Migration
-- The feed no longer folds runs that share a fold label. The label stays, as
-- a short tag in front of the result sentence, so the column drops "fold".
ALTER TABLE runs RENAME COLUMN fold_label TO label;
