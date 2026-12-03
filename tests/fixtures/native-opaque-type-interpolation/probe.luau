local Report = {}
function Report.first(value)
    return (("type=%*"):format((type(value))))
end
function Report.field(payload)
    return (("field=%*"):format((typeof(payload.Value))))
end
function Report.constant()
    return (("constant=%*"):format((type(7))))
end
function Report.shadow(type, value)
    return (("shadow=%*"):format((type(value))))
end
return Report
