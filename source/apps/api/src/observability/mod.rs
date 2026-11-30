pub mod collector;
pub mod logs;
pub mod parser;
pub mod query;
pub(crate) mod recent_clients;
pub mod routes;
pub use collector::{CollectorHandle, start};
pub use routes::{router, view};
