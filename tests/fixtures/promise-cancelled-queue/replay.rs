// Cargo integration test in a temporary copy of the pinned Rosetta manifest.
// Importing its crate root gives access to its unmodified library VM and tracer.
include!(concat!(env!("ROSETTA_ROOT"), "/src/main.rs"));

#[test]
fn replay_promise() {
    let fixtures = std::path::PathBuf::from(std::env::var_os("PROMISE_FIXTURES").unwrap());
    let candidate = std::fs::read(std::env::var_os("RECOVERED_BYTECODE").unwrap()).unwrap();
    let original = std::fs::read(fixtures.join("O0g1+x5.luauc")).unwrap();
    let full_spec = std::path::Path::new(env!("ROSETTA_ROOT")).join("libraries/promise/spec.luau");
    for (scope, spec) in [("focused", fixtures.join("spec.luau")), ("full", full_spec)] {
        let library = luau::Library::new("promise", &std::fs::read_to_string(spec).unwrap()).unwrap();
        let expected = luau::run_with(&original, Some(&library));
        let actual = luau::run_with(&candidate, Some(&library));
        println!("{scope}: {} oracle lines, {} / {} traced calls", expected.log.len(), expected.calls.count, actual.calls.count);
        assert_eq!(actual.log, expected.log);
        assert_eq!(actual.ending, expected.ending);
        assert_eq!(actual.state, expected.state);
        if scope == "focused" {
            assert_eq!(expected.log.iter().filter(|line| line.starts_with("ok\t")).count(), 2);
            assert_eq!(actual.calls, expected.calls);
        }
    }
}
