return function(keys, record)
    return {
        [keys.First] = "first",
        later = record("later"),
    }
end
