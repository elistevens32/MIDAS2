#!/usr/bin/env node
/**
 * Code Analysis Script
 * Phase 1.1: Deep Investigation - Code Analysis
 * 
 * Analyzes codebase for potential issues:
 * - Unbounded loops
 * - Missing await statements
 * - Synchronous operations in async contexts
 * 
 * Usage:
 *   node scripts/diagnostics/code-analysis.js [directory]
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const targetDir = process.argv[2] || 'jobs';

console.log('═══════════════════════════════════════════════════════════');
console.log('🔍 Code Analysis - Phase 1.1: Deep Investigation');
console.log('═══════════════════════════════════════════════════════════');
console.log(`📁 Analyzing directory: ${targetDir}`);
console.log();

const issues = {
  unboundedLoops: [],
  missingAwaits: [],
  synchronousOps: []
};

function findJsFiles(dir, fileList = []) {
  const files = fs.readdirSync(dir);
  
  files.forEach(file => {
    const filePath = path.join(dir, file);
    const stat = fs.statSync(filePath);
    
    if (stat.isDirectory() && !filePath.includes('node_modules')) {
      findJsFiles(filePath, fileList);
    } else if (file.endsWith('.js') && !file.includes('node_modules')) {
      fileList.push(filePath);
    }
  });
  
  return fileList;
}

function analyzeFile(filePath) {
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    const lines = content.split('\n');
    const relativePath = path.relative(process.cwd(), filePath);
    
    // Check for unbounded while loops
    lines.forEach((line, index) => {
      const lineNum = index + 1;
      
      // Unbounded while loops (no clear exit condition)
      if (line.match(/while\s*\([^)]*\)\s*\{/) && !line.includes('break') && !line.includes('return')) {
        // Check if next 20 lines have break/return
        const nextLines = lines.slice(index, index + 20).join('\n');
        if (!nextLines.match(/break|return|throw/)) {
          issues.unboundedLoops.push({
            file: relativePath,
            line: lineNum,
            code: line.trim()
          });
        }
      }
      
      // Missing await in async functions
      if (line.match(/async\s+.*\(/)) {
        // Check next few lines for function calls without await
        const nextLines = lines.slice(index, index + 10);
        nextLines.forEach((nextLine, offset) => {
          if (nextLine.match(/(queue\.|worker\.|db\.|redis\.|fetch\(|axios\.|request\().*\(/) && 
              !nextLine.includes('await') && 
              !nextLine.includes('return') &&
              !nextLine.includes('//')) {
            issues.missingAwaits.push({
              file: relativePath,
              line: lineNum + offset,
              code: nextLine.trim()
            });
          }
        });
      }
      
      // Synchronous operations that could block
      if (line.match(/(fs\.readFileSync|fs\.writeFileSync|fs\.existsSync|JSON\.parse|JSON\.stringify|require\().*\(/) &&
          !line.includes('//') &&
          !line.includes('try')) {
        issues.synchronousOps.push({
          file: relativePath,
          line: lineNum,
          code: line.trim()
        });
      }
    });
  } catch (error) {
    console.error(`Error analyzing ${filePath}:`, error.message);
  }
}

// Find and analyze files
const files = findJsFiles(targetDir);
console.log(`📄 Found ${files.length} JavaScript files to analyze`);
console.log();

files.forEach(file => analyzeFile(file));

// Report findings
console.log('═══════════════════════════════════════════════════════════');
console.log('📊 Analysis Results');
console.log('═══════════════════════════════════════════════════════════');
console.log();

if (issues.unboundedLoops.length > 0) {
  console.log(`⚠️  Potential Unbounded Loops: ${issues.unboundedLoops.length}`);
  issues.unboundedLoops.slice(0, 10).forEach(issue => {
    console.log(`   ${issue.file}:${issue.line}`);
    console.log(`      ${issue.code}`);
  });
  if (issues.unboundedLoops.length > 10) {
    console.log(`   ... and ${issues.unboundedLoops.length - 10} more`);
  }
  console.log();
}

if (issues.missingAwaits.length > 0) {
  console.log(`⚠️  Potential Missing Awaits: ${issues.missingAwaits.length}`);
  issues.missingAwaits.slice(0, 10).forEach(issue => {
    console.log(`   ${issue.file}:${issue.line}`);
    console.log(`      ${issue.code}`);
  });
  if (issues.missingAwaits.length > 10) {
    console.log(`   ... and ${issues.missingAwaits.length - 10} more`);
  }
  console.log();
}

if (issues.synchronousOps.length > 0) {
  console.log(`⚠️  Synchronous Operations (may block): ${issues.synchronousOps.length}`);
  issues.synchronousOps.slice(0, 10).forEach(issue => {
    console.log(`   ${issue.file}:${issue.line}`);
    console.log(`      ${issue.code}`);
  });
  if (issues.synchronousOps.length > 10) {
    console.log(`   ... and ${issues.synchronousOps.length - 10} more`);
  }
  console.log();
}

if (issues.unboundedLoops.length === 0 && 
    issues.missingAwaits.length === 0 && 
    issues.synchronousOps.length === 0) {
  console.log('✅ No obvious issues found in code analysis');
  console.log('   (Note: This is a basic analysis - manual review still recommended)');
}

console.log();
console.log('✅ Code analysis complete');
