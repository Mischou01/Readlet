//! A book's readings: every time it was read, so reading it again keeps the earlier dates and
//! each finish counts in its own year (docs/PLAN.md D34).
//!
//! The status says where the book is now; the readings are its history, plus the one in progress.
//! Records written before there were readings, or by an older Readlet on another device, only
//! have the status, so `settle` works out what it implies. It's a pure function of the merged
//! record: every device arrives at the same readings, under the same ids.

use super::model::{BookRecord, Reading, Stamped};

/// The id of a book's first reading, the same on every device.
const FIRST: &str = "first";
const DAY_MS: i64 = 86_400_000;

fn is_open(reading: &Reading) -> bool {
    !reading.deleted && !reading.finished
}

fn is_finished(reading: &Reading) -> bool {
    !reading.deleted && reading.finished
}

/// The reading in progress. If two devices started one each, it's the later.
fn open_reading(record: &BookRecord) -> Option<&Reading> {
    record
        .readings
        .iter()
        .filter(|r| is_open(r))
        .max_by(|a, b| {
            a.created_at
                .cmp(&b.created_at)
                .then_with(|| a.id.cmp(&b.id))
        })
}

/// When the reading in progress began, if the book had been finished before: progress from
/// before then belongs to an earlier reading.
pub fn restarted_at(record: &BookRecord) -> Option<i64> {
    match record.status.as_ref()?.value.as_str() {
        // Marked "To read" after it was finished: it's to be read from the start.
        "toRead" if record.readings.iter().any(is_finished) => {
            Some(record.status.as_ref()?.updated_at)
        }
        "reading" | "setAside" => open_reading(record)
            .map(|r| r.created_at)
            .filter(|at| *at > 0),
        _ => None,
    }
}

/// Makes a merged record's readings agree with its status, and leaves out the place an earlier
/// reading ended at.
pub fn settle(record: &mut BookRecord) {
    let Some(status) = record.status.clone() else {
        return;
    };
    let open = open_reading(record).map(|r| r.id.clone());
    // At most one is in progress, and none once the book is finished.
    record
        .readings
        .retain(|r| !is_open(r) || Some(&r.id) == open.as_ref());
    match status.value.as_str() {
        "finished" => {
            // Finishing a book stamps its reading and its status alike. Without such a reading,
            // an older Readlet set the status.
            let recorded = record
                .readings
                .iter()
                .any(|r| !is_open(r) && r.updated_at >= status.updated_at);
            if recorded {
                record.readings.retain(|r| !is_open(r));
            } else if let Some(reading) = record.readings.iter_mut().find(|r| is_open(r)) {
                reading.finished = true;
                reading.finished_at = Some(status.updated_at);
                reading.updated_at = status.updated_at;
            } else if record.readings.is_empty() {
                record.readings.push(Reading {
                    finished: true,
                    finished_at: Some(status.updated_at),
                    updated_at: status.updated_at,
                    ..Reading::new(FIRST)
                });
            }
        }
        "reading" | "setAside" if open.is_none() && record.readings.is_empty() => {
            record.readings.push(Reading::new(FIRST));
        }
        _ => {}
    }
    record.readings.sort_by(|a, b| {
        let key = |r: &Reading| {
            (
                is_open(r),
                r.finished_at.or(r.started_at).unwrap_or(r.created_at),
            )
        };
        key(a).cmp(&key(b)).then_with(|| a.id.cmp(&b.id))
    });
    if let Some(at) = restarted_at(record) {
        record.progress = record.progress.take().filter(|p| p.updated_at >= at);
    }
}

/// Marks a settled record. `None` if it's marked that way already, so finishing a book twice
/// doesn't move its date. `first_read` finds when reading began, after a time.
pub fn set_status(
    record: &BookRecord,
    status: &str,
    at: i64,
    new_id: &str,
    first_read: impl Fn(i64) -> Option<i64>,
) -> Option<BookRecord> {
    if record.status.as_ref().is_some_and(|s| s.value == status) {
        return None;
    }
    let mut next = record.clone();
    let mut status = status;
    let last_finish = record
        .readings
        .iter()
        .filter(|r| is_finished(r))
        .map(|r| r.finished_at.unwrap_or(0))
        .max();
    let reread = last_finish.is_some();
    let read_at = record.progress.as_ref().map(|p| p.updated_at);
    let started = |r: &Reading| {
        r.started_at
            .or_else(|| first_read(last_finish.unwrap_or(0)))
    };
    let fresh = Reading::new(if record.readings.is_empty() {
        FIRST
    } else {
        new_id
    });
    let open = next.readings.iter_mut().find(|r| is_open(r));
    match (status, open) {
        // A reread that never got anywhere was a slip, or a change of mind: not a second finish.
        ("finished", Some(open)) if reread && read_at.is_none() => {
            open.deleted = true;
            open.updated_at = at;
        }
        ("finished", Some(open)) => {
            open.started_at = started(open);
            open.finished = true;
            open.finished_at = Some(at);
            open.updated_at = at;
        }
        // Back to "Finished" without having read on.
        ("finished", None)
            if last_finish.is_some_and(|f| read_at.is_none_or(|read| read < f + DAY_MS)) => {}
        ("finished", None) => next.readings.push(Reading {
            started_at: started(&fresh),
            finished: true,
            finished_at: Some(at),
            updated_at: at,
            ..fresh
        }),
        // Giving up on a reread leaves the book as finished as it was.
        ("setAside", Some(open)) if reread => {
            open.deleted = true;
            open.updated_at = at;
            status = "finished";
        }
        ("toRead", Some(open)) => {
            open.deleted = true;
            open.updated_at = at;
        }
        ("reading", None) => next.readings.push(Reading {
            created_at: if reread { at } else { 0 },
            started_at: if reread || read_at.is_none() {
                Some(at)
            } else {
                first_read(0)
            },
            updated_at: at,
            ..fresh
        }),
        _ => {}
    }
    next.status = Some(Stamped {
        value: status.to_owned(),
        updated_at: at,
    });
    Some(next)
}

/// Undoes finishing: the last finished reading goes on.
pub fn reopen(record: &BookRecord, at: i64) -> Option<BookRecord> {
    let mut next = record.clone();
    let last = next
        .readings
        .iter_mut()
        .filter(|r| is_finished(r))
        .max_by_key(|r| r.finished_at.unwrap_or(0))?;
    last.finished = false;
    last.finished_at = None;
    last.updated_at = at;
    next.status = Some(Stamped {
        value: "reading".into(),
        updated_at: at,
    });
    Some(next)
}

#[cfg(test)]
mod tests {
    use super::super::merge::merge_books;
    use super::super::model::Progress;
    use super::*;

    const D: i64 = DAY_MS;

    fn with_status(status: &str, at: i64) -> BookRecord {
        BookRecord {
            status: Some(Stamped {
                value: status.into(),
                updated_at: at,
            }),
            ..BookRecord::new("fp")
        }
    }

    fn settled(records: &[BookRecord]) -> BookRecord {
        merge_books("fp", records.to_vec())
    }

    fn read_to(record: &mut BookRecord, fraction: f64, at: i64) {
        record.progress = Some(Progress {
            cfi: "epubcfi(/6/2)".into(),
            fraction,
            label: None,
            updated_at: at,
        });
    }

    fn mark(record: &BookRecord, status: &str, at: i64) -> BookRecord {
        let next = set_status(record, status, at, &format!("r{at}"), |_| None).unwrap();
        settled(&[next])
    }

    fn finishes(record: &BookRecord) -> Vec<Option<i64>> {
        record
            .readings
            .iter()
            .filter(|r| is_finished(r))
            .map(|r| r.finished_at)
            .collect()
    }

    fn status(record: &BookRecord) -> &str {
        &record.status.as_ref().unwrap().value
    }

    #[test]
    fn a_status_from_before_readings_becomes_the_first_one() {
        let book = settled(&[with_status("finished", 5 * D)]);
        assert_eq!(finishes(&book), [Some(5 * D)]);
        assert_eq!(book.readings[0].id, FIRST);
        // Unmarked books, and those to read, have none.
        assert!(settled(&[BookRecord::new("fp")]).readings.is_empty());
        assert!(settled(&[with_status("toRead", 1)]).readings.is_empty());
    }

    #[test]
    fn reading_again_keeps_the_earlier_finish_and_starts_over() {
        let mut book = with_status("finished", 5 * D);
        read_to(&mut book, 1.0, 5 * D);
        let mut again = mark(&settled(&[book]), "reading", 400 * D);
        assert_eq!(status(&again), "reading");
        assert_eq!(finishes(&again), [Some(5 * D)]);
        assert!(again.progress.is_none(), "from the first page");
        assert_eq!(restarted_at(&again), Some(400 * D));

        read_to(&mut again, 1.0, 410 * D);
        let done = mark(&again, "finished", 410 * D);
        assert_eq!(finishes(&done), [Some(5 * D), Some(410 * D)]);
        assert_eq!(done.readings[1].started_at, Some(400 * D));
        assert_eq!(done.progress.unwrap().fraction, 1.0);
    }

    #[test]
    fn finishing_twice_keeps_the_date() {
        let book = settled(&[with_status("finished", 5 * D)]);
        assert!(set_status(&book, "finished", 9 * D, "x", |_| None).is_none());
    }

    #[test]
    fn marking_back_and_forth_doesnt_add_a_finish() {
        let mut book = with_status("finished", 5 * D);
        read_to(&mut book, 1.0, 5 * D);
        let book = settled(&[book]);
        for other in ["reading", "toRead", "setAside"] {
            let back = mark(&mark(&book, other, 50 * D), "finished", 51 * D);
            assert_eq!(finishes(&back), [Some(5 * D)], "through {other}");
            assert_eq!(status(&back), "finished");
        }
    }

    #[test]
    fn setting_aside_keeps_the_place_and_a_reread_goes_back_to_finished() {
        let mut book = with_status("reading", D);
        read_to(&mut book, 0.3, 2 * D);
        let aside = mark(&settled(&[book]), "setAside", 3 * D);
        assert_eq!(status(&aside), "setAside");
        assert_eq!(aside.progress.as_ref().unwrap().fraction, 0.3);
        let on = mark(&aside, "reading", 4 * D);
        assert_eq!(on.readings.len(), 1);
        assert_eq!(on.progress.unwrap().fraction, 0.3);

        let mut again = mark(&settled(&[with_status("finished", D)]), "reading", 9 * D);
        read_to(&mut again, 0.2, 10 * D);
        let given_up = mark(&again, "setAside", 11 * D);
        assert_eq!(status(&given_up), "finished");
        assert_eq!(finishes(&given_up), [Some(D)]);
    }

    #[test]
    fn the_start_comes_from_the_first_session_when_it_wasnt_recorded() {
        let mut book = BookRecord::new("fp");
        read_to(&mut book, 1.0, 20 * D);
        let next = set_status(&book, "finished", 20 * D, "x", |since| Some(since + 7 * D)).unwrap();
        assert_eq!(next.readings[0].started_at, Some(7 * D));
    }

    #[test]
    fn undoing_a_finish_carries_the_reading_on() {
        let mut book = with_status("reading", D);
        read_to(&mut book, 1.0, 2 * D);
        let done = mark(&settled(&[book]), "finished", 2 * D);
        let undone = settled(&[reopen(&done, 2 * D + 1).unwrap()]);
        assert_eq!(status(&undone), "reading");
        assert!(finishes(&undone).is_empty());
        assert_eq!(undone.readings.len(), 1);
        assert_eq!(undone.progress.unwrap().fraction, 1.0);
        assert!(reopen(&BookRecord::new("fp"), 1).is_none());
    }

    #[test]
    fn an_older_readlet_finishing_a_reread_finishes_its_reading() {
        let again = mark(&settled(&[with_status("finished", D)]), "reading", 9 * D);
        let phone = with_status("finished", 12 * D);
        let a = settled(&[again.clone(), phone.clone()]);
        assert_eq!(finishes(&a), [Some(D), Some(12 * D)]);
        assert_eq!(a, settled(&[phone, again]), "in any order");
    }

    #[test]
    fn two_devices_starting_over_make_one_reading() {
        let book = settled(&[with_status("finished", D)]);
        let laptop = mark(&book, "reading", 9 * D);
        let phone = mark(&book, "reading", 10 * D);
        let mut both = settled(&[laptop.clone(), phone.clone()]);
        assert_eq!(both.readings.len(), 2);
        read_to(&mut both, 1.0, 20 * D);
        let done = mark(&both, "finished", 20 * D);
        let all = settled(&[laptop, phone, done]);
        assert_eq!(finishes(&all), [Some(D), Some(20 * D)]);
        assert!(!all.readings.iter().any(is_open));
    }

    #[test]
    fn a_deleted_reading_stays_deleted() {
        let mut book = settled(&[with_status("finished", D)]);
        book.readings[0].deleted = true;
        book.readings[0].updated_at = 2 * D;
        let merged = settled(&[with_status("finished", D), book]);
        assert!(finishes(&merged).is_empty());
    }
}
