local Class = { prototype = {} }
Class.__index = Class.prototype

local function signal(receiver, ...)
    return receiver.sentinel, ...
end
Class.prototype.signal = signal

local function forward(receiver, ...)
    return receiver:signal(...)
end
Class.prototype.forward = forward

local function unrelated(receiver, ...)
    return receiver:alien(...)
end
Class.prototype.unrelated = unrelated

local function generic(receiver, ...)
    return receiver:signal(...)
end
Class.generic = generic

return Class
