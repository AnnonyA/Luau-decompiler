local function build(receiver, produce)
    return function()
        for _ = 1, 2 do
            local item = receiver.make(produce())
            receiver.consume(item)
        end
    end
end
return build
