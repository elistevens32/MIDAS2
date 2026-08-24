document.addEventListener('DOMContentLoaded', function() {
    // Ensure Moment.js is loaded
    if (typeof moment === 'undefined') {
        console.error('Moment.js is not loaded');
        return;
    }

    $('#stockHistoryTable').DataTable({
        "pagingType": "full_numbers",
        "lengthMenu": [10, 25, 50, 100],
        "columnDefs": [
            {
                "targets": 0,
                "render": function(data) {
                    return moment(data).format('MM/DD/YYYY');
                }
            }
        ]
    });

    function toggleTable(tableId) {
        var table = document.getElementById(tableId);
        if (table.classList.contains("collapsed-table")) {
            table.classList.remove("collapsed-table");
            document.querySelector(`.${tableId}-expand-btn`).textContent = "Collapse Table";
        } else {
            table.classList.add("collapsed-table");
            document.querySelector(`.${tableId}-expand-btn`).textContent = "Expand Table";
        }
    }

    window.toggleTable = toggleTable;

    // Tab functionality
    const tabs = document.querySelectorAll('.nav-link');
    const contents = document.querySelectorAll('.tab-content');
    
    tabs.forEach((tab) => {
        tab.addEventListener('click', () => {
            tabs.forEach(t => t.classList.remove('active'));
            contents.forEach(c => c.classList.remove('active'));

            tab.classList.add('active');
            const contentId = tab.getAttribute('data-tab');
            document.getElementById(contentId).classList.add('active');
        });
    });
});