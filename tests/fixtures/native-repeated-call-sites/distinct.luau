local function build(receiver, produce)
    return function()
        local item = receiver.make(produce())
        receiver.consume(item)
        local second = receiver.make(produce())
        receiver.consume(second)
    end
end
return build
