use rusqlite::{params, Connection};
use still_core::{ReviewLibrary, ReviewMark};
use std::sync::{Arc, Barrier};

#[test]
fn restricted_merge_preserves_trash_and_unrelated_metadata() {
    let db = scratch("trash");
    let library = ReviewLibrary::open_read_write(&db).unwrap();
    let path = "/photos/bird.jpg";
    library.save_review(path, 2, ReviewMark::Trash).unwrap();
    let sql = Connection::open(&db).unwrap();
    sql.execute("INSERT INTO photo_analysis VALUES (?1, 1, ?2)", params![path, b"metadata".as_slice()]).unwrap();
    let before = library.versioned_review(path).unwrap();
    let (conflict, rated) = library.patch_review(path, &before.revision, Some(5), None, None).unwrap();
    assert!(!conflict);
    assert_eq!((rated.rating, rated.mark), (5, ReviewMark::Trash));
    let (conflict, unfavorited) = library.patch_review(path, &rated.revision, None, Some(false), None).unwrap();
    assert!(!conflict);
    assert_eq!(unfavorited.mark, ReviewMark::Trash);
    let (conflict, latest) = library.patch_review(path, &unfavorited.revision, None, Some(true), None).unwrap();
    assert!(conflict);
    assert_eq!(latest, unfavorited);
    assert_eq!(sql.query_row("SELECT payload FROM photo_analysis", [], |r| r.get::<_, Vec<u8>>(0)).unwrap(), b"metadata");
    assert!(library.patch_review(path, &latest.revision, Some(6), None, None).is_err());
    assert!(library.patch_review(path, &latest.revision, None, None, None).is_err());
    let (conflict, cleared) = library.patch_review(path, &latest.revision, None, None, Some(false)).unwrap();
    assert!(!conflict);
    assert_eq!((cleared.rating, cleared.mark), (5, ReviewMark::None));
    assert!(library.patch_review(path, &latest.revision, None, None, Some(true)).unwrap().0);
    let (conflict, marked) = library.patch_review(path, &cleared.revision, None, None, Some(true)).unwrap();
    assert!(!conflict);
    assert_eq!((marked.rating, marked.mark), (5, ReviewMark::Trash));
}

#[test]
fn revisions_detect_desktop_writes_and_delete_reinsert_even_after_reopen() {
    let db = scratch("reopen");
    let library = ReviewLibrary::open_read_write(&db).unwrap();
    let path = "/photos/bird.jpg";
    let empty = library.versioned_review(path).unwrap();
    let (_, favorite) = library.patch_review(path, &empty.revision, None, Some(true), None).unwrap();
    assert_eq!((favorite.rating, favorite.mark), (0, ReviewMark::Keep));
    library.save_review(path, 4, ReviewMark::Keep).unwrap();
    let (conflict, desktop) = library.patch_review(path, &favorite.revision, Some(1), None, None).unwrap();
    assert!(conflict);
    assert_eq!((desktop.rating, desktop.mark), (4, ReviewMark::Keep));
    let sql = Connection::open(&db).unwrap();
    sql.execute("DELETE FROM photo_reviews WHERE path = ?1", [path]).unwrap();
    sql.execute("INSERT INTO photo_reviews VALUES (?1, 4, 'keep')", [path]).unwrap();
    drop(library);
    let reopened = ReviewLibrary::open_read_write(&db).unwrap();
    assert!(reopened.patch_review(path, &desktop.revision, None, Some(false), None).unwrap().0);
    let current = reopened.versioned_review(path).unwrap();
    let (conflict, cleared) = reopened.patch_review(path, &current.revision, None, Some(false), None).unwrap();
    assert!(!conflict);
    assert_eq!((cleared.rating, cleared.mark), (4, ReviewMark::None));
}

#[test]
fn concurrent_clients_cannot_both_commit_the_same_revision() {
    let db = scratch("concurrent");
    ReviewLibrary::open_read_write(&db).unwrap();
    let barrier = Arc::new(Barrier::new(2));
    let clients: Vec<_> = (1..=2).map(|rating| {
        let db = db.clone();
        let barrier = barrier.clone();
        std::thread::spawn(move || {
            let library = ReviewLibrary::open_read_write(&db).unwrap();
            barrier.wait();
            library.patch_review("/photos/bird.jpg", "0", Some(rating), None, None).unwrap()
        })
    }).collect();
    let results: Vec<_> = clients.into_iter().map(|t| t.join().unwrap()).collect();
    assert_eq!(results.iter().filter(|(conflict, _)| !conflict).count(), 1);
    assert_eq!(results[0].1, results[1].1);
}

fn scratch(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("still-mobile-review-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir.join("library.sqlite")
}
