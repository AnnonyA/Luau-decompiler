#[allow(dead_code)]
#[path = "../../../rosetta/src/lex.rs"]
mod lex;
use lex::{Kind,Token};
use similar::{Algorithm,DiffTag,capture_diff_slices_deadline,get_diff_ratio};
use std::{collections::BTreeMap,env,fs,path::Path,time::{Duration,Instant}};
use serde_json::{json,Value};

fn shape<'a>(t: &[Token<'a>])->Vec<&'a str>{
    t.iter().map(|t|match t.kind{Kind::Name=>"n",Kind::Number=>"0",Kind::Str=>"s",_=>t.text}).collect()
}
// Allocate each changed token to exactly one syntactic family. This reports
// token locations; a causal attribution requires a fixed-byte ablation.
fn family(t:&[Token], i:usize)-> &'static str{
    let v=&t[i];
    if matches!(v.text,"if"|"then"|"else"|"elseif"|"end"|"do"|"while"|"repeat"|"until"|"for"|"in"|"break"|"continue"){
        return "control";
    }
    if v.text=="local" || (i>0 && t[i-1].text=="local") ||
       (v.text=="=" && i>=2 && t[i-2].text=="local") {return "bindings";}
    if matches!(v.text,"function"|"return"|"..."){return "functions and returns";}
    if v.text==":" && t.get(i+1).is_some_and(|n|matches!(n.text,"number"|"boolean"|"string"|"nil"|"any"|"unknown")){return "types";}
    if matches!(v.kind,Kind::Name|Kind::Number|Kind::Str) || matches!(v.text,"("|")"|"."|":"|"["|"]"|"+"|"-"|"*"|"/"|"//"|"%"|"^"|".."|"and"|"or"|"not"|"=="|"~="|"<"|">"|"<="|">="|"#"|"true"|"false"|"nil"){return "expressions";}
    "other syntax"
}
fn main(){
    let a:Vec<_>=env::args().collect();let fixed=Path::new(&a[1]);let out=Path::new(&a[2]);
    let rows: Vec<Value>=serde_json::from_slice(&fs::read(fixed.join("manifest.json")).unwrap()).unwrap();
    for row in rows{
        let n=row["name"].as_str().unwrap(); let p=row["profile"].as_str().unwrap();
        let src=fs::read_to_string(fixed.join("sources").join(format!("{n}.luau"))).unwrap();
        let output=fs::read_to_string(out.join(format!("{n}-{p}.luau"))).unwrap();
        let (x,y)=(lex::tokenize(&src),lex::tokenize(&output));
        let (sx,sy)=(shape(&x),shape(&y));
        let ops=capture_diff_slices_deadline(Algorithm::Myers,&sx,&sy,Some(Instant::now()+Duration::from_secs(2)));
        let mut missing=BTreeMap::new();let mut extra=BTreeMap::new();
        for op in &ops{
            if op.tag()==DiffTag::Equal {continue;}
            for i in op.old_range(){*missing.entry(family(&x,i)).or_insert(0usize)+=1;}
            for i in op.new_range(){*extra.entry(family(&y,i)).or_insert(0usize)+=1;}
        }
        let similarity=100.*get_diff_ratio(&ops,x.len(),y.len()) as f64;
        println!("{}",json!({"name":n,"profile":p,"section":row["section"],"sha256":row["sha256"],
          "source_tokens":x.len(),"output_tokens":y.len(),"similarity":similarity,"missing":missing,"extra":extra,
          "locals":[lex::declared(&x).len(),lex::declared(&y).len()],
          "nesting":[lex::nesting(&x).max,lex::nesting(&y).max],"endless":[lex::endless_loops(&x),lex::endless_loops(&y)]}));
    }
}
