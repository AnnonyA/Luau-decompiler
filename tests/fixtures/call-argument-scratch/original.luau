local function check(first, second)
    assert(type(first) == "number", "bad first argument")
    assert(type(second) == "string", "bad second argument")
end
return check
