//! Bounded Myers line comparison for the read-only configuration preview.
use serde::Serialize;

pub(super) const MAX_LINES: usize = 2_000;
const MAX_DISTANCE: usize = 5_000;
const MAX_TRACE_CELLS: usize = 1_000_000;
const CONTEXT: usize = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Edit {
    Equal,
    Removed,
    Added,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Hunk<'a> {
    old_start: usize,
    new_start: usize,
    lines: Vec<(Edit, &'a str)>,
}

pub(super) struct Diff<'a> {
    pub hunks: Vec<Hunk<'a>>,
    pub added: usize,
    pub removed: usize,
}

pub(super) fn compare<'a>(
    before: &'a str,
    after: &'a str,
    budget: &mut usize,
    stop: &dyn Fn() -> bool,
) -> Option<Diff<'a>> {
    let old: Vec<_> = before.split_inclusive('\n').take(MAX_LINES + 1).collect();
    let new: Vec<_> = after.split_inclusive('\n').take(MAX_LINES + 1).collect();
    if old.len().max(new.len()) > MAX_LINES || stop() {
        return None;
    }
    let prefix = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
    let suffix = old[prefix..].iter().rev().zip(new[prefix..].iter().rev())
        .take_while(|(a, b)| a == b).count();
    let middle = shortest_edits(
        &old[prefix..old.len() - suffix], &new[prefix..new.len() - suffix], budget, stop,
    )?;
    let added = middle.iter().filter(|&&edit| edit == Edit::Added).count();
    let removed = middle.iter().filter(|&&edit| edit == Edit::Removed).count();
    let edits: Vec<_> = std::iter::repeat_n(Edit::Equal, prefix).chain(middle)
        .chain(std::iter::repeat_n(Edit::Equal, suffix)).collect();
    let mut ranges: Vec<std::ops::Range<usize>> = Vec::new();
    for (index, edit) in edits.iter().enumerate() {
        if *edit == Edit::Equal {
            continue;
        }
        let start = index.saturating_sub(CONTEXT);
        let end = (index + CONTEXT + 1).min(edits.len());
        if let Some(last) = ranges.last_mut().filter(|last| last.end >= start) {
            last.end = end;
        } else {
            ranges.push(start..end);
        }
    }
    if ranges.iter().map(|range| range.len() + 1).sum::<usize>() > MAX_LINES {
        return None;
    }
    let mut old_index = 0;
    let mut new_index = 0;
    let lines: Vec<_> = edits.into_iter().map(|edit| {
        let at = (old_index, new_index);
        let text = if edit == Edit::Added { new[new_index] } else { old[old_index] };
        old_index += usize::from(edit != Edit::Added);
        new_index += usize::from(edit != Edit::Removed);
        (at, (edit, text))
    }).collect();
    let hunks = ranges.into_iter().map(|range| {
        let (old_start, new_start) = lines[range.start].0;
        Hunk { old_start, new_start, lines: lines[range].iter().map(|(_, line)| *line).collect() }
    }).collect();
    Some(Diff { hunks, added, removed })
}

fn spend(budget: &mut usize, cost: usize) -> Option<()> {
    let remaining = budget.checked_sub(cost);
    *budget = remaining.unwrap_or(0);
    remaining.map(|_| ())
}

fn shortest_edits(
    old: &[&str], new: &[&str], budget: &mut usize, stop: &dyn Fn() -> bool,
) -> Option<Vec<Edit>> {
    let total = old.len() + new.len();
    spend(budget, total)?;
    if old.is_empty() || new.is_empty() {
        return (total <= MAX_DISTANCE).then(|| vec![if old.is_empty() { Edit::Added } else { Edit::Removed }; total]);
    }
    // At edit distance d, only d + 1 diagonals are reachable. Keep their furthest x.
    let mut trace: Vec<Vec<usize>> = Vec::new();
    let mut cells = 0;
    for d in 0..=total.min(MAX_DISTANCE) {
        cells += d + 1;
        if cells > MAX_TRACE_CELLS || stop() {
            return None;
        }
        spend(budget, d + 1)?;
        let mut row = Vec::with_capacity(d + 1);
        for diagonal in 0..=d {
            let (mut x, mut y) = if d == 0 {
                (0, 0)
            } else {
                let (_, previous_x, edit) = previous(&trace[d - 1], diagonal);
                let x = previous_x + usize::from(edit == Edit::Removed);
                let y = (x as isize + d as isize - 2 * diagonal as isize) as usize;
                (x, y)
            };
            let start = x;
            while old.get(x).zip(new.get(y)).is_some_and(|(a, b)| a == b) {
                x += 1;
                y += 1;
            }
            spend(budget, x - start)?;
            if x == old.len() && y == new.len() {
                return Some(backtrack(&trace, diagonal, x, y));
            }
            row.push(x);
        }
        trace.push(row);
    }
    None
}

fn previous(row: &[usize], diagonal: usize) -> (usize, usize, Edit) {
    if diagonal == 0 || (diagonal < row.len() && row[diagonal - 1] < row[diagonal]) {
        (diagonal, row[diagonal], Edit::Added)
    } else {
        (diagonal - 1, row[diagonal - 1], Edit::Removed)
    }
}

fn backtrack(trace: &[Vec<usize>], mut diagonal: usize, mut x: usize, mut y: usize) -> Vec<Edit> {
    let mut edits = Vec::with_capacity(x + y);
    for row in trace.iter().rev() {
        let (next_diagonal, prev_x, edit) = previous(row, diagonal);
        let snake = x - prev_x - usize::from(edit == Edit::Removed);
        edits.extend(std::iter::repeat_n(Edit::Equal, snake));
        edits.push(edit);
        x = prev_x;
        y -= snake + usize::from(edit == Edit::Added);
        diagonal = next_diagonal;
    }
    edits.extend(std::iter::repeat_n(Edit::Equal, x));
    assert_eq!(x, y);
    edits.reverse();
    edits
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hunks_round_trip_and_keep_trailing_newlines() {
        let words = ["one\n", "two\n", "one"];
        let inputs: Vec<_> = (0..125usize).map(|mut seed| {
            let mut text = String::new();
            for _ in 0..3 {
                if let Some(word) = words.get(seed % 5) { text.push_str(word); }
                seed /= 5;
            }
            text
        }).collect();
        for before in &inputs {
            for after in &inputs {
                let diff = compare(before, after, &mut 10_000, &|| false).unwrap();
                let mut old = before.split_inclusive('\n').peekable();
                let mut index = 0;
                let mut result = String::new();
                for hunk in diff.hunks {
                    while index < hunk.old_start {
                        result.push_str(old.next().unwrap());
                        index += 1;
                    }
                    for (edit, line) in hunk.lines {
                        if edit != Edit::Added {
                            assert_eq!(old.next(), Some(line));
                            index += 1;
                        }
                        if edit != Edit::Removed { result.push_str(line); }
                    }
                }
                result.extend(old);
                assert_eq!(&result, after, "{before:?} -> {after:?}");
            }
        }
    }

    #[test]
    fn limits_are_omissions() {
        assert!(compare("a\n", "b\n", &mut 0, &|| false).is_none());
        assert!(compare("a\n", "b\n", &mut 10_000, &|| true).is_none());
        assert!(compare(&"a\n".repeat(MAX_LINES + 1), "", &mut 10_000, &|| false).is_none());
        assert!(compare(&"a\n".repeat(MAX_LINES), &"b\n".repeat(MAX_LINES), &mut usize::MAX, &|| false).is_none());
    }
}
