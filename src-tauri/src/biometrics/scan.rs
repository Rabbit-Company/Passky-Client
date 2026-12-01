use std::time::Duration;

use serde::Serialize;
#[cfg(any(target_os = "linux", test))]
use tokio::sync::Notify;

pub const ATTEMPTS: u32 = 3;
pub const TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScanError {
    Unavailable,
    NoFingerprints,
    Busy,
    Cancelled,
    TimedOut,
    NoMatch,
    Failed,
}

impl ScanError {
    pub fn code(self) -> &'static str {
        match self {
            Self::Unavailable => "unavailable",
            Self::NoFingerprints => "no-fingerprints",
            Self::Busy => "busy",
            Self::Cancelled => "cancelled",
            Self::TimedOut => "timed-out",
            Self::NoMatch => "no-match",
            Self::Failed => "failed",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub kind: &'static str,
    pub attempts_left: u32,
}

#[cfg(any(target_os = "linux", test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reading {
    Match,
    NoMatch,
    Retry,
    Failed,
}

#[cfg(any(target_os = "linux", test))]
pub fn reading(result: &str) -> Reading {
    match result {
        "verify-match" => Reading::Match,
        "verify-no-match" => Reading::NoMatch,
        "verify-retry-scan"
        | "verify-swipe-too-short"
        | "verify-finger-not-centered"
        | "verify-remove-and-retry" => Reading::Retry,
        _ => Reading::Failed,
    }
}

#[cfg(any(target_os = "linux", test))]
pub(crate) trait Sensor {
    async fn start(&mut self) -> Result<(), ScanError>;
    async fn next(&mut self) -> Option<Reading>;
    async fn stop(&mut self);
}

#[cfg(any(target_os = "linux", test))]
pub async fn verify(
    sensor: &mut impl Sensor,
    progress: impl Fn(Progress),
    cancel: &Notify,
    timeout: Duration,
) -> Result<(), ScanError> {
    let outcome = tokio::select! {
        outcome = attempts(sensor, &progress) => outcome,
        _ = cancel.notified() => Err(ScanError::Cancelled),
        _ = tokio::time::sleep(timeout) => Err(ScanError::TimedOut),
    };
    sensor.stop().await;
    outcome
}

#[cfg(any(target_os = "linux", test))]
async fn attempts(sensor: &mut impl Sensor, progress: &impl Fn(Progress)) -> Result<(), ScanError> {
    progress(Progress {
        kind: "touch",
        attempts_left: ATTEMPTS,
    });

    for attempt in 1..=ATTEMPTS {
        let attempts_left = ATTEMPTS - attempt + 1;
        sensor.start().await?;

        loop {
            match sensor.next().await {
                Some(Reading::Match) => return Ok(()),
                Some(Reading::Retry) => progress(Progress {
                    kind: "retry",
                    attempts_left,
                }),
                Some(Reading::NoMatch) => break,
                Some(Reading::Failed) | None => return Err(ScanError::Failed),
            }
        }

        sensor.stop().await;
        if attempt < ATTEMPTS {
            progress(Progress {
                kind: "no-match",
                attempts_left: attempts_left - 1,
            });
        }
    }

    Err(ScanError::NoMatch)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;
    use std::sync::Mutex;

    #[derive(Default)]
    struct FakeSensor {
        readings: VecDeque<Option<Reading>>,
        starts: u32,
        stops: u32,
        refuse: Option<ScanError>,
    }

    impl FakeSensor {
        fn with(readings: &[Reading]) -> Self {
            Self {
                readings: readings.iter().copied().map(Some).collect(),
                ..Self::default()
            }
        }
    }

    impl Sensor for FakeSensor {
        async fn start(&mut self) -> Result<(), ScanError> {
            self.starts += 1;
            self.refuse.map_or(Ok(()), Err)
        }

        async fn next(&mut self) -> Option<Reading> {
            match self.readings.pop_front() {
                Some(reading) => reading,
                None => std::future::pending().await,
            }
        }

        async fn stop(&mut self) {
            self.stops += 1;
        }
    }

    async fn run(
        sensor: &mut FakeSensor,
        timeout: Duration,
    ) -> (Result<(), ScanError>, Vec<Progress>) {
        let seen = Mutex::new(Vec::new());
        let outcome = verify(
            sensor,
            |progress| seen.lock().unwrap().push(progress),
            &Notify::new(),
            timeout,
        )
        .await;
        (outcome, seen.into_inner().unwrap())
    }

    #[tokio::test]
    async fn a_matching_finger_passes() {
        let mut sensor = FakeSensor::with(&[Reading::Retry, Reading::Match]);
        let (outcome, progress) = run(&mut sensor, TIMEOUT).await;

        assert_eq!(outcome, Ok(()));
        assert_eq!(
            progress,
            vec![
                Progress {
                    kind: "touch",
                    attempts_left: 3
                },
                Progress {
                    kind: "retry",
                    attempts_left: 3
                }
            ]
        );
        assert_eq!((sensor.starts, sensor.stops), (1, 1));
    }

    #[tokio::test]
    async fn gives_three_attempts_and_then_refuses() {
        let mut sensor = FakeSensor::with(&[
            Reading::NoMatch,
            Reading::NoMatch,
            Reading::NoMatch,
            Reading::Match,
        ]);
        let (outcome, progress) = run(&mut sensor, TIMEOUT).await;

        assert_eq!(outcome, Err(ScanError::NoMatch));
        assert_eq!(sensor.starts, 3);
        assert_eq!(
            progress
                .iter()
                .filter(|progress| progress.kind == "no-match")
                .map(|progress| progress.attempts_left)
                .collect::<Vec<_>>(),
            vec![2, 1]
        );
    }

    #[tokio::test]
    async fn a_second_attempt_can_match() {
        let mut sensor = FakeSensor::with(&[Reading::NoMatch, Reading::Match]);
        assert_eq!(run(&mut sensor, TIMEOUT).await.0, Ok(()));
        assert_eq!(sensor.starts, 2);
    }

    #[tokio::test]
    async fn sensor_errors_end_the_scan() {
        let mut sensor = FakeSensor::with(&[Reading::Failed]);
        assert_eq!(run(&mut sensor, TIMEOUT).await.0, Err(ScanError::Failed));

        let mut refusing = FakeSensor {
            refuse: Some(ScanError::NoFingerprints),
            ..FakeSensor::default()
        };
        assert_eq!(
            run(&mut refusing, TIMEOUT).await.0,
            Err(ScanError::NoFingerprints)
        );
        assert_eq!(refusing.stops, 1);
    }

    #[tokio::test]
    async fn stops_waiting_after_the_timeout() {
        let mut sensor = FakeSensor::default();
        assert_eq!(
            run(&mut sensor, Duration::from_millis(50)).await.0,
            Err(ScanError::TimedOut)
        );
        assert_eq!(sensor.stops, 1);
    }

    #[tokio::test]
    async fn can_be_cancelled_before_and_during_the_scan() {
        let cancel = Notify::new();
        cancel.notify_one();
        let mut sensor = FakeSensor::default();
        assert_eq!(
            verify(&mut sensor, |_| (), &cancel, TIMEOUT).await,
            Err(ScanError::Cancelled)
        );
        assert_eq!(sensor.stops, 1);
    }

    #[test]
    fn understands_fprintd_results() {
        assert_eq!(reading("verify-match"), Reading::Match);
        assert_eq!(reading("verify-no-match"), Reading::NoMatch);
        assert_eq!(reading("verify-finger-not-centered"), Reading::Retry);
        assert_eq!(reading("verify-disconnected"), Reading::Failed);
        assert_eq!(reading("verify-unknown-error"), Reading::Failed);
    }
}
