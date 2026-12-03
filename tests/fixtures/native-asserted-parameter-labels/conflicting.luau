local function run(actual, callback, ...)
    assert(type(actual) == "number", "Parameter #1 (decoy) to Run.invoke must be a number")
    return callback(actual, ...)
end
return run
