//! Local, stateless v1 numeric sampler. No paths, identities or model access.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{self, Read};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use std::{env, process, thread};
use tiny_http::{Header, Method, Request, Response, Server};

const VERSION: &str = "1";
const CAPABILITY: &str = "linear.sample";
const LIMIT: f64 = 1_000_000.0;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Linear {
    k: f64,
    b: f64,
    xs: Vec<f64>,
}

#[derive(Serialize, Debug, PartialEq)]
struct Point {
    x: f64,
    y: f64,
}

fn sample(input: Linear) -> Option<Vec<Point>> {
    let valid = |v: f64| v.is_finite() && v.abs() <= LIMIT;
    if !valid(input.k) || !valid(input.b) || !(1..=64).contains(&input.xs.len()) {
        return None;
    }
    input
        .xs
        .into_iter()
        .map(|x| {
            valid(x).then_some(Point {
                x,
                y: input.k * x + input.b,
            })
        })
        .collect()
}

fn header<'a>(r: &'a Request, name: &'static str) -> &'a str {
    r.headers()
        .iter()
        .find(|h| h.field.equiv(name))
        .map_or("", |h| h.value.as_str())
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

fn handle(r: &mut Request, auth: &str, id: &str) -> Result<Value, (u16, &'static str)> {
    if header(r, "Authorization") != auth {
        return Err((401, "unauthorized"));
    }
    if header(r, "X-Learning-Version") != VERSION {
        return Err((409, "incompatible_version"));
    }
    if id.is_empty() {
        return Err((400, "invalid_request"));
    }
    match (r.method(), r.url()) {
        (Method::Get, "/health/ready") => return Ok(json!({"capabilities":[CAPABILITY]})),
        (Method::Post, "/v1/compute/sample") => (),
        _ => return Err((404, "unknown_operation")),
    }
    let deadline = header(r, "X-Deadline-Ms")
        .parse::<u128>()
        .map_err(|_| (400, "invalid_request"))?;
    if now_ms() >= deadline {
        return Err((504, "timeout"));
    }
    if r.body_length().is_none_or(|n| n > 8192) {
        return Err((413, "invalid_request"));
    }
    let mut bytes = Vec::new();
    r.as_reader()
        .take(8193)
        .read_to_end(&mut bytes)
        .map_err(|_| (400, "invalid_request"))?;
    let input = serde_json::from_slice(&bytes).map_err(|_| (400, "invalid_request"))?;
    let points = sample(input).ok_or((400, "invalid_request"))?;
    if now_ms() >= deadline {
        return Err((504, "timeout"));
    }
    Ok(json!({"points":points}))
}

fn serve(mut request: Request, auth: &str) {
    let start = Instant::now();
    let raw = header(&request, "X-Request-ID");
    let id = if raw.len() == 32 && raw.bytes().all(|c| c.is_ascii_hexdigit()) {
        raw.to_owned()
    } else {
        String::new()
    };
    let (status, mut body) = match handle(&mut request, auth, &id) {
        Ok(value) => (200, value),
        Err((status, code)) => (
            status,
            json!({"error":{"code":code,"retryable":status>=500}}),
        ),
    };
    body["request_id"] = json!(id);
    body["version"] = json!(VERSION);
    if request.url() == "/v1/compute/sample" {
        eprintln!(
            "{}",
            json!({"service":"rust","request_id":id,"status":status,"elapsed_us":start.elapsed().as_micros()})
        );
    }
    let _ = request.respond(
        Response::from_string(body.to_string())
            .with_status_code(status)
            .with_header(Header::from_bytes("Content-Type", "application/json").unwrap()),
    );
}

fn main() {
    let token = env::var("COMPUTE_TOKEN").expect("missing credential");
    assert!(token.len() >= 32, "invalid credential");
    let port = env::var("LP_PORT")
        .unwrap_or_else(|_| "0".into())
        .parse::<u16>()
        .expect("invalid port");
    let server = Server::http((std::net::Ipv4Addr::LOCALHOST, port)).expect("loopback bind failed");
    println!(
        "{}",
        json!({"port":server.server_addr().to_ip().unwrap().port()})
    );
    if env::var("LP_WATCH_STDIN").as_deref() == Ok("1") {
        thread::spawn(|| {
            let _ = io::copy(&mut io::stdin(), &mut io::sink());
            process::exit(0);
        });
    }
    let auth = format!("Bearer {token}");
    // Bound the number of workers, even on malformed requests.
    let server = std::sync::Arc::new(server);
    thread::scope(|scope| {
        for _ in 0..4 {
            let (server, auth) = (server.clone(), &auth);
            scope.spawn(move || {
                for req in server.incoming_requests() {
                    serve(req, auth)
                }
            });
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn book_and_independent_examples() {
        assert_eq!(
            sample(Linear {
                k: -2.,
                b: 4.,
                xs: vec![0., 2.]
            })
            .unwrap(),
            [Point { x: 0., y: 4. }, Point { x: 2., y: 0. }]
        );
        assert_eq!(
            sample(Linear {
                k: 0.5,
                b: -2.,
                xs: vec![-3., 1.]
            })
            .unwrap()[0]
                .y,
            -3.5
        );
    }
    #[test]
    fn rejects_unbounded_or_non_numeric_input() {
        for xs in [vec![], vec![f64::NAN], vec![LIMIT + 1.], vec![0.; 65]] {
            assert!(sample(Linear { k: 1., b: 0., xs }).is_none());
        }
        assert!(serde_json::from_str::<Linear>(r#"{"k":1,"b":0,"xs":[2],"script":""}"#).is_err());
    }
}
