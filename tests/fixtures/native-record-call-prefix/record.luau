local factory = require(script.Parent.Factory)
local strict = require(script.Parent.strict)
local ExamplePhase = strict({
    First = factory.create("a"),
    Second = factory.create("b"),
    Third = factory.create("c"),
    F4 = factory.create("4"),
    F5 = factory.create("5"),
    F6 = factory.create("6"),
    F7 = factory.create("7"),
    F8 = factory.create("8"),
    F9 = factory.create("9"),
}, "ExamplePhase")
return ExamplePhase
