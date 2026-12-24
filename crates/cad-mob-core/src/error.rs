use thiserror::Error;

#[derive(Debug, Error)]
pub enum CadMobError {
    #[error("input trajectory payload is empty")]
    EmptyInput,

    #[error(
        "unable to detect supported format (expected GeoJSON, Porto CSV, T-Drive CSV, GTFS shapes.txt, or GTFS stop_times.txt)"
    )]
    UnsupportedFormat,

    #[error("invalid GeoJSON payload: {0}")]
    InvalidGeoJson(String),

    #[error("CSV parse error: {0}")]
    CsvParse(String),

    #[error("invalid configuration: {0}")]
    InvalidConfig(String),

    #[error("invalid closure zone: {0}")]
    InvalidClosureZone(String),

    #[error("no valid trajectories remained after parsing and cleaning")]
    NoValidTrajectories,
}
