local typed: {[string]: number} = {}
local plain = {}
local idle: {[string]: number} = {}
return function(k)
    return typed[k], plain[k]
end, idle
