local shared = { kind = "shared", value = observe("setup") }
inspect(shared)
return {
    first = shared,
    second = { kind = "second", value = observe("2") },
    third = { kind = "third", value = observe("3") },
    fourth = shared,
    fifth = { kind = "fifth", value = observe("5") },
    sixth = { kind = "sixth", value = observe("6") },
}
